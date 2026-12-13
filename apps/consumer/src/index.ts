import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as RpcClient from "effect/rpc/RpcClient"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Schema from "effect/Schema"

import * as NodeSocket from "@effect/platform-node/NodeSocket"

import { MessageRpcGroup, endpointSuffix } from "@waesim/application/rpc-contract.js"

export * from "@waesim/domain/index.js"

export const WaesimClient = RpcClient.make(MessageRpcGroup)

type WaesimUrl = typeof WaesimUrl.Type
const WaesimUrl = Schema.TemplateLiteral([
  Schema.Literals(["ws", "wss"]),
  "://",
  Schema.String,
]).pipe(Schema.check(Schema.makeFilter((url) => !url.endsWith("/") || "Must not end with a slash")))

export const WaesimLayer = (url: WaesimUrl) =>
  Effect.gen(function* () {
    const checkedUrl = WaesimUrl.make(url)
    return RpcClient.layerProtocolSocket().pipe(
      Layer.provide(NodeSocket.layerWebSocket(checkedUrl + endpointSuffix)),
      Layer.provide(RpcSerialization.layerJson),
    )
  }).pipe(Layer.unwrap)
