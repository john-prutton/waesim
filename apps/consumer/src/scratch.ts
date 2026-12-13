import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"

import { makeMessageReply, Topic, WaesimClient, WaesimLayer } from "./index.js"

Effect.gen(function* () {
  const { sendMessage, subscribeToTopic } = yield* WaesimClient

  const messages = subscribeToTopic({
    topic: Topic.make("Test group"),
  })

  yield* messages.pipe(
    Stream.runForEach((inboundMessage) =>
      Effect.gen(function* () {
        yield* Effect.log(inboundMessage)

        yield* sendMessage({
          outboundMessage: makeMessageReply({
            inboundMessage,
            content: { _tag: "Text", body: "hello" },
          }),
        })
      }),
    ),
  )
}).pipe(Effect.scoped, Effect.provide(WaesimLayer("ws://localhost:3000")), Effect.runPromise)
