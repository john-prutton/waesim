// ai generated

import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import * as SqlClient from "effect/sql/SqlClient"

import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  type SignalDataSet,
  type SignalDataTypeMap,
} from "@whiskeysockets/baileys"

const WRITE_CHUNK = 1_000
const PAGE_SIZE = 500

export class AuthStateDecodeError extends Schema.TaggedError<
  AuthStateDecodeError,
  { readonly brand: unique symbol }
>()("AuthStateDecodeError", { record: Schema.String, cause: Schema.Defect() }) {}

const encode = (value: unknown): string => JSON.stringify(value, BufferJSON.replacer)

const decode = <A>(record: string, text: string) =>
  Effect.try({
    try: () => JSON.parse(text, BufferJSON.reviver) as A,
    catch: (cause) => new AuthStateDecodeError({ record, cause }),
  })

const decodeKey = <T extends keyof SignalDataTypeMap>(type: T, id: string, text: string) =>
  decode<any>(`${type}:${id}`, text).pipe(
    Effect.map((value): SignalDataTypeMap[T] =>
      type === "app-state-sync-key" && value
        ? (proto.Message.AppStateSyncKeyData.fromObject(value) as any)
        : value,
    ),
  )

export const ensureSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SELECT pg_advisory_xact_lock(hashtextextended('baileys_auth_schema', 0))`
      yield* sql`
      CREATE TABLE IF NOT EXISTS baileys_creds (
        session_id TEXT PRIMARY KEY,
        value      TEXT NOT NULL
      )`
      yield* sql`
      CREATE TABLE IF NOT EXISTS baileys_signal_keys (
        session_id TEXT NOT NULL,
        type       TEXT NOT NULL,
        id         TEXT NOT NULL,
        value      TEXT NOT NULL,
        PRIMARY KEY (session_id, type, id)
      )`
    }),
  )
})

export const makePostgresAuthState = Effect.fnUntraced(function* (sessionId: string) {
  const sql = yield* SqlClient.SqlClient
  const run = Effect.runPromiseWith(yield* Effect.context<never>())
  const writes = yield* Semaphore.make(1)

  yield* ensureSchema

  const credsRows = yield* sql<{ value: string }>`
    SELECT value FROM baileys_creds WHERE session_id = ${sessionId}`
  const creds = credsRows[0]
    ? yield* decode<AuthenticationCreds>("creds", credsRows[0].value)
    : initAuthCreds()

  const locked = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    writes.withPermit(
      sql.withTransaction(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${sessionId}, 0))`.pipe(
          Effect.andThen(effect),
        ),
      ),
    )

  const getKeys = Effect.fnUntraced(function* <T extends keyof SignalDataTypeMap>(
    type: T,
    ids: ReadonlyArray<string>,
  ) {
    const out: { [id: string]: SignalDataTypeMap[T] } = {}
    if (ids.length === 0) return out
    const rows = yield* sql<{ id: string; value: string }>`
      SELECT id, value FROM baileys_signal_keys
      WHERE session_id = ${sessionId} AND type = ${type} AND ${sql.in("id", ids)}`
    for (const row of rows) {
      out[row.id] = yield* decodeKey(type, row.id, row.value)
    }
    return out
  })

  const setKeys = (data: SignalDataSet) =>
    Effect.suspend(() => {
      const upserts: Array<{ session_id: string; type: string; id: string; value: string }> = []
      const deletes: Array<{ type: string; ids: Array<string> }> = []

      // Serialise before the first await, so later mutation by the caller can't leak in.
      for (const [type, bucket] of Object.entries(data)) {
        const removed: Array<string> = []
        for (const [id, value] of Object.entries(bucket ?? {})) {
          if (value === null || value === undefined) removed.push(id)
          else upserts.push({ session_id: sessionId, type, id, value: encode(value) })
        }
        if (removed.length > 0) deletes.push({ type, ids: removed })
      }

      if (upserts.length === 0 && deletes.length === 0) return Effect.void

      return locked(
        Effect.gen(function* () {
          for (const { type, ids } of deletes) {
            for (const chunk of Arr.chunksOf(ids, WRITE_CHUNK)) {
              yield* sql`
              DELETE FROM baileys_signal_keys
              WHERE session_id = ${sessionId} AND type = ${type} AND ${sql.in("id", chunk)}`
            }
          }
          for (const chunk of Arr.chunksOf(upserts, WRITE_CHUNK)) {
            yield* sql`
            INSERT INTO baileys_signal_keys ${sql.insert(chunk)}
            ON CONFLICT (session_id, type, id) DO UPDATE SET value = EXCLUDED.value`
          }
        }),
      )
    })

  const clearKeys = locked(sql`DELETE FROM baileys_signal_keys WHERE session_id = ${sessionId}`)

  const saveCreds = Effect.suspend(() =>
    writes.withPermit(sql`
      INSERT INTO baileys_creds (session_id, value)
      VALUES (${sessionId}, ${encode(creds)})
      ON CONFLICT (session_id) DO UPDATE SET value = EXCLUDED.value`),
  )

  async function* list<T extends keyof SignalDataTypeMap>(type: T) {
    let after: string | undefined
    while (true) {
      const rows = await run(sql<{ id: string; value: string }>`
        SELECT id, value FROM baileys_signal_keys
        WHERE session_id = ${sessionId} AND type = ${type}
          ${after === undefined ? sql`` : sql`AND id > ${after}`}
        ORDER BY id LIMIT ${PAGE_SIZE}`)
      for (const row of rows) {
        yield [row.id, await run(decodeKey(type, row.id, row.value))] as const
      }
      if (rows.length < PAGE_SIZE) return
      after = rows[rows.length - 1]!.id
    }
  }

  async function* listIds(type: keyof SignalDataTypeMap) {
    let after: string | undefined
    while (true) {
      const rows = await run(sql<{ id: string }>`
        SELECT id FROM baileys_signal_keys
        WHERE session_id = ${sessionId} AND type = ${type}
          ${after === undefined ? sql`` : sql`AND id > ${after}`}
        ORDER BY id LIMIT ${PAGE_SIZE}`)
      for (const row of rows) yield row.id
      if (rows.length < PAGE_SIZE) return
      after = rows[rows.length - 1]!.id
    }
  }

  const state: AuthenticationState = {
    creds,
    keys: {
      get: (type, ids) => run(getKeys(type, ids)),
      set: (data) => run(Effect.asVoid(setKeys(data))),
      clear: () => run(Effect.asVoid(clearKeys)),
      list,
      listIds,
    },
  }

  return {
    state,
    saveCreds: (): Promise<void> => run(Effect.asVoid(saveCreds)),
  }
})
