import {
  APIGatewayRequestAuthorizerEvent,
  APIGatewayAuthorizerResult,
  Context,
} from "aws-lambda";

export const handler = async (
  event: APIGatewayRequestAuthorizerEvent,
  context: Context,
): Promise<APIGatewayAuthorizerResult | { statusCode: number }> => {
  console.log("authorizer", JSON.stringify({ event, context }));
  const groupId = event.queryStringParameters?.groupId;

  if (!groupId) {
    return { statusCode: 401 };
  }

  return {
    principalId: "user",
    policyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Action: "execute-api:Invoke",
          Effect: "Allow",
          Resource: event.methodArn,
        },
      ],
    },
    context: {
      groupId,
    },
  };
};
