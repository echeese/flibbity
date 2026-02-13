import * as cdk from "aws-cdk-lib/core";
import { Construct } from "constructs";
import * as apigatewayv2 from "aws-cdk-lib/aws-apigatewayv2";
import {
  WebSocketLambdaIntegration,
  WebSocketAwsIntegration,
} from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { WebSocketLambdaAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as sqs from "aws-cdk-lib/aws-sqs";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambdaEventSources from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction, BundlingOptions } from "aws-cdk-lib/aws-lambda-nodejs";
import * as path from "path";
import { Runtime } from "aws-cdk-lib/aws-lambda";

const sharedBundling: BundlingOptions = {
  externalModules: ["@aws-sdk/*"],
};

const sharedRuntime = Runtime.NODEJS_24_X;

export class InfrastructureStack extends cdk.Stack {
  public readonly webSocketApi: apigatewayv2.WebSocketApi;
  public readonly webSocketStage: apigatewayv2.WebSocketStage;
  public readonly messageQueue: sqs.Queue;
  public readonly connectionsTable: dynamodb.Table;
  public readonly gameStateTable: dynamodb.Table;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // DynamoDB table — tracks connectionId per groupId
    this.connectionsTable = new dynamodb.Table(this, "ConnectionsTable", {
      partitionKey: { name: "groupId", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "connectionId", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // GSI to look up groupId by connectionId (needed for $disconnect)
    this.connectionsTable.addGlobalSecondaryIndex({
      indexName: "ConnectionIndex",
      partitionKey: {
        name: "connectionId",
        type: dynamodb.AttributeType.STRING,
      },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    });

    // DynamoDB table — persists game state per group
    this.gameStateTable = new dynamodb.Table(this, "GameStateTable", {
      partitionKey: { name: "groupId", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Dead-letter queue for poison messages
    const dlq = new sqs.Queue(this, "MessageDLQ", {
      fifo: true,
      contentBasedDeduplication: false,
    });

    // FIFO SQS Queue
    this.messageQueue = new sqs.Queue(this, "MessageQueue", {
      fifo: true,
      contentBasedDeduplication: false,
      deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
    });

    // Lambda functions
    const authorizerFn = new NodejsFunction(this, "AuthorizerFn", {
      entry: path.join(__dirname, "authorizer", "index.ts"),
      bundling: sharedBundling,
      runtime: sharedRuntime,
    });

    const connectFn = new NodejsFunction(this, "ConnectFn", {
      entry: path.join(__dirname, "connect", "index.ts"),
      bundling: sharedBundling,
      environment: {
        TABLE_NAME: this.connectionsTable.tableName,
      },
      runtime: sharedRuntime,
    });
    this.connectionsTable.grantWriteData(connectFn);

    const disconnectFn = new NodejsFunction(this, "DisconnectFn", {
      entry: path.join(__dirname, "disconnect", "index.ts"),
      bundling: sharedBundling,
      environment: {
        TABLE_NAME: this.connectionsTable.tableName,
      },
      runtime: sharedRuntime,
    });
    this.connectionsTable.grantReadWriteData(disconnectFn);

    // IAM role for API Gateway to send messages to SQS
    const apiGatewayRole = new iam.Role(this, "ApiGatewaySqsRole", {
      assumedBy: new iam.ServicePrincipal("apigateway.amazonaws.com"),
    });
    this.messageQueue.grantSendMessages(apiGatewayRole);

    // WebSocket API with all routes
    this.webSocketApi = new apigatewayv2.WebSocketApi(this, "WebSocketApi", {
      connectRouteOptions: {
        integration: new WebSocketLambdaIntegration(
          "ConnectIntegration",
          connectFn,
        ),
        authorizer: new WebSocketLambdaAuthorizer(
          "GroupIdAuthorizer",
          authorizerFn,
          {
            identitySource: ["route.request.querystring.groupId"],
          },
        ),
      },
      disconnectRouteOptions: {
        integration: new WebSocketLambdaIntegration(
          "DisconnectIntegration",
          disconnectFn,
        ),
      },
      defaultRouteOptions: {
        integration: new WebSocketAwsIntegration("SqsIntegration", {
          integrationUri: `arn:${this.partition}:apigateway:${this.region}:sqs:path/${this.account}/${this.messageQueue.queueName}`,
          integrationMethod: "POST",
          credentialsRole: apiGatewayRole,
          passthroughBehavior: apigatewayv2.PassthroughBehavior.NEVER,
          requestParameters: {
            "integration.request.header.Content-Type":
              "'application/x-www-form-urlencoded'",
          },
          requestTemplates: {
            $default:
              "Action=SendMessage"
              + "&MessageGroupId=$context.authorizer.groupId"
              + "&MessageDeduplicationId=$context.requestId"
              + "&MessageAttribute.1.Name=connectionId"
              + "&MessageAttribute.1.Value.StringValue=$context.connectionId"
              + "&MessageAttribute.1.Value.DataType=String"
              + "&MessageBody=$util.urlEncode($input.json($util.escapeJavaScript('$').replaceAll(\"\\\\'\",\"'\")))",
          },
          templateSelectionExpression: "\\$default",
        }),
      },
    });

    this.webSocketStage = new apigatewayv2.WebSocketStage(
      this,
      "WebSocketStage",
      {
        webSocketApi: this.webSocketApi,
        stageName: "prod",
        autoDeploy: true,
      },
    );

    // Consumer Lambda — relays queued messages to group connections
    const consumerFn = new NodejsFunction(this, "ConsumerFn", {
      entry: path.join(__dirname, "consumer", "index.ts"),
      bundling: sharedBundling,
      environment: {
        TABLE_NAME: this.connectionsTable.tableName,
        GAME_STATE_TABLE_NAME: this.gameStateTable.tableName,
        WEBSOCKET_ENDPOINT: this.webSocketStage.callbackUrl,
      },
      runtime: sharedRuntime,
    });

    this.connectionsTable.grantReadWriteData(consumerFn);
    this.gameStateTable.grantReadWriteData(consumerFn);
    this.webSocketStage.grantManagementApiAccess(consumerFn);

    consumerFn.addEventSource(
      new lambdaEventSources.SqsEventSource(this.messageQueue, {
        reportBatchItemFailures: true,
      }),
    );

    // Outputs
    new cdk.CfnOutput(this, "WebSocketUrl", {
      value: this.webSocketStage.url,
    });
  }
}
