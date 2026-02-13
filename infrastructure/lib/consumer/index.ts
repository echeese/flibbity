import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import {
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { SQSHandler } from "aws-lambda";
import { deriveClientState, GameState, PlayerEvent, reduce } from "./reducer";

const ddb = new DynamoDBClient();
const apigw = new ApiGatewayManagementApiClient({
  endpoint: process.env.WEBSOCKET_ENDPOINT,
});

async function loadState(groupId: string): Promise<GameState | null> {
  const { Item } = await ddb.send(
    new GetItemCommand({
      TableName: process.env.GAME_STATE_TABLE_NAME,
      Key: { groupId: { S: groupId } },
    }),
  );
  if (!Item) return null;
  const record = unmarshall(Item);
  return record.state as GameState;
}

async function saveState(groupId: string, state: GameState): Promise<void> {
  await ddb.send(
    new PutItemCommand({
      TableName: process.env.GAME_STATE_TABLE_NAME,
      Item: marshall({ groupId, state }, { removeUndefinedValues: true }),
    }),
  );
}

export const handler: SQSHandler = async (event, context) => {
  console.log("handler event", JSON.stringify({ event, context }));
  // Group records by MessageGroupId, preserving per-record info
  const grouped = new Map<
    string,
    { records: { event: PlayerEvent; messageId: string }[] }
  >();
  const batchItemFailures: { itemIdentifier: string }[] = [];

  for (const record of event.Records) {
    const groupId = record.attributes.MessageGroupId!;
    let playerEvent: PlayerEvent;
    try {
      playerEvent = JSON.parse(record.body);
    } catch {
      console.error("Unparseable message, skipping", {
        messageId: record.messageId,
        body: record.body,
      });
      continue; // not retryable — drop it
    }
    if (!grouped.has(groupId)) grouped.set(groupId, { records: [] });
    grouped
      .get(groupId)!
      .records.push({ event: playerEvent, messageId: record.messageId });
  }

  for (const [groupId, { records }] of grouped) {
    let state = await loadState(groupId);
    let appliedCount = 0;

    // Apply events one at a time; skip individual bad events
    for (const { event: playerEvent } of records) {
      try {
        state = reduce(state, playerEvent);
        appliedCount++;
      } catch (err) {
        console.error("Failed to reduce event, skipping", {
          groupId,
          playerEvent,
          err,
        });
      }
    }

    try {
      if (appliedCount > 0) {
        await saveState(groupId, state!);
      }

      // Derive what clients should see and broadcast final state once
      const clientState = deriveClientState(state!);
      const message = JSON.stringify(clientState);

      // Broadcast to all connections in the group
      const { Items: connections } = await ddb.send(
        new QueryCommand({
          TableName: process.env.TABLE_NAME,
          KeyConditionExpression: "groupId = :gid",
          ExpressionAttributeValues: { ":gid": { S: groupId } },
        }),
      );

      if (!connections) continue;

      const postCalls = connections.map((item) => {
        const connectionId = item.connectionId.S!;
        return apigw
          .send(
            new PostToConnectionCommand({
              ConnectionId: connectionId,
              Data: message,
            }),
          )
          .catch(
            (err: {
              $metadata?: { httpStatusCode?: number };
              name?: string;
            }) => {
              if (
                err.$metadata?.httpStatusCode === 410 ||
                err.name === "GoneException"
              ) {
                return ddb.send(
                  new DeleteItemCommand({
                    TableName: process.env.TABLE_NAME,
                    Key: {
                      groupId: { S: groupId },
                      connectionId: { S: connectionId },
                    },
                  }),
                );
              }
              throw err;
            },
          );
      });

      await Promise.all(postCalls);
    } catch {
      // Infrastructure failure (DynamoDB/APIGW) — retry all messages in this group
      for (const { messageId } of records) {
        batchItemFailures.push({ itemIdentifier: messageId });
      }
    }
  }

  return { batchItemFailures };
};
