import {
  APIGatewayProxyEvent,
  APIGatewayProxyHandler,
  APIGatewayProxyResult,
  Context,
} from "aws-lambda";
import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";

const ddb = new DynamoDBClient();

export const handler: APIGatewayProxyHandler = async (
  event,
  context,
): Promise<APIGatewayProxyResult> => {
  console.log("authorizer", JSON.stringify({ event, context }));
  const connectionId = event.requestContext.connectionId!;
  const groupId = (event.requestContext.authorizer as Record<string, string>)
    .groupId;

  await ddb.send(
    new PutItemCommand({
      TableName: process.env.TABLE_NAME,
      Item: {
        groupId: { S: groupId },
        connectionId: { S: connectionId },
      },
    }),
  );

  return { statusCode: 200, body: "" };
};
