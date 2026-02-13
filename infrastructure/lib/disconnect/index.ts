import { APIGatewayProxyWebsocketHandlerV2 } from "aws-lambda";
import {
  DynamoDBClient,
  QueryCommand,
  DeleteItemCommand,
} from "@aws-sdk/client-dynamodb";

const ddb = new DynamoDBClient();

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (
  event,
  context,
) => {
  const connectionId = event.requestContext.connectionId!;

  console.log("disconnect event", JSON.stringify({ event, context }));

  // Authorizer context is not available on $disconnect, so we query by connectionId
  // using a scan with filter. For production, consider adding a GSI on connectionId.
  const { Items: items } = await ddb.send(
    new QueryCommand({
      TableName: process.env.TABLE_NAME,
      IndexName: "ConnectionIndex",
      KeyConditionExpression: "connectionId = :cid",
      ExpressionAttributeValues: { ":cid": { S: connectionId } },
    }),
  );

  if (items && items.length > 0) {
    const groupId = items[0].groupId.S!;
    await ddb.send(
      new DeleteItemCommand({
        TableName: process.env.TABLE_NAME,
        Key: {
          groupId: { S: groupId },
          connectionId: { S: connectionId },
        },
      }),
    );
  }

  return { statusCode: 200, body: "" };
};
