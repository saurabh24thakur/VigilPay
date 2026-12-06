import { DEFAULT_CARD_AVERAGE, VELOCITY_WINDOW_MS, haversine } from "@vigilpay/shared";
import type { RuleContext, TransactionEvent } from "@vigilpay/shared";

const CARD_TTL_MS = 24 * 60 * 60 * 1_000;

// Read the prior context and update the card's state atomically. This makes
// concurrent events for one card observe a serial order on Redis.
const LOAD_CONTEXT_LUA = `
local ts = tonumber(ARGV[1])
local velocityWindow = tonumber(ARGV[2])
local txId = ARGV[3]
local amount = tonumber(ARGV[4])
local deviceId = ARGV[5]
local latitude = ARGV[6]
local longitude = ARGV[7]
local defaultAverage = tonumber(ARGV[8])
local cardTtlMs = tonumber(ARGV[9])

local savedContext = redis.call('GET', KEYS[7])
if savedContext then return cjson.decode(savedContext) end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ts - velocityWindow)

local amountSum = tonumber(redis.call('GET', KEYS[2])) or 0
local amountCount = tonumber(redis.call('GET', KEYS[3])) or 0
local average = defaultAverage
if amountCount > 0 then average = amountSum / amountCount end

local lastLatitude = redis.call('HGET', KEYS[5], 'lat') or ''
local lastLongitude = redis.call('HGET', KEYS[5], 'lng') or ''
local created = tonumber(redis.call('GET', KEYS[6]))
if not created then
  redis.call('SET', KEYS[6], ts, 'NX')
  created = tonumber(redis.call('GET', KEYS[6])) or ts
end
local accountAgeDays = math.max(0, (ts - created) / 86400000)

local inserted = redis.call('ZADD', KEYS[1], 'NX', ts, txId)
local isNewDevice = 0
if inserted == 1 then
  redis.call('INCRBYFLOAT', KEYS[2], amount)
  redis.call('INCR', KEYS[3])
  isNewDevice = redis.call('SADD', KEYS[4], deviceId)
  redis.call('HSET', KEYS[5], 'lat', latitude, 'lng', longitude, 'ts', ts)
end

redis.call('PEXPIRE', KEYS[1], velocityWindow * 2)
for index = 2, 6 do redis.call('PEXPIRE', KEYS[index], cardTtlMs) end

local context = {
  tostring(redis.call('ZCARD', KEYS[1])),
  tostring(average),
  lastLatitude,
  lastLongitude,
  tostring(isNewDevice),
  tostring(accountAgeDays),
  tostring(inserted)
}
redis.call('SET', KEYS[7], cjson.encode(context), 'PX', cardTtlMs)
return context
`;

type EvalScript = (script: string, keys: string[], args: string[]) => Promise<unknown>;
type EvalScriptBatch = (commands: Array<{ script: string; keys: string[]; args: string[] }>) => Promise<unknown[]>;

export function createRedisContextLoader(evalScript: EvalScript, evalBatch?: EvalScriptBatch) {
  function commandFor(event: TransactionEvent) {
    const cardKey = `card:{${event.cardId}}`;
    const keys = [
      `${cardKey}:tx`,
      `${cardKey}:sum`,
      `${cardKey}:cnt`,
      `${cardKey}:devices`,
      `${cardKey}:geo`,
      `${cardKey}:created`,
      `${cardKey}:event:${encodeURIComponent(event.id)}`,
    ];
    const args = [
      String(event.ts),
      String(VELOCITY_WINDOW_MS),
      event.id,
      String(event.amount),
      event.deviceId,
      String(event.geo.lat),
      String(event.geo.lng),
      String(DEFAULT_CARD_AVERAGE),
      String(CARD_TTL_MS),
    ];
    return { script: LOAD_CONTEXT_LUA, keys, args };
  }

  function parseContext(result: unknown, event: TransactionEvent): RuleContext {
    if (!Array.isArray(result) || result.length < 6) throw new Error("Redis returned an invalid per-card context");
    const [txCount, cardAverage, latitude, longitude, isNewDevice, accountAgeDays] = result as Array<string | number>;
    const lastKnownGeo = latitude !== "" && longitude !== ""
      ? { lat: Number(latitude), lng: Number(longitude) }
      : undefined;
    return {
      txCountInWindow: Number(txCount) || 0,
      cardAvgAmount: Number(cardAverage) || DEFAULT_CARD_AVERAGE,
      lastKnownGeo,
      distanceKm: lastKnownGeo ? haversine(event.geo, lastKnownGeo) : undefined,
      isNewDevice: Number(isNewDevice) === 1,
      accountAgeDays: Number(accountAgeDays) || 0,
    };
  }

  return Object.assign(
    async (event: TransactionEvent): Promise<RuleContext> => {
      const command = commandFor(event);
      return parseContext(await evalScript(command.script, command.keys, command.args), event);
    },
    {
      batch: async (events: TransactionEvent[]): Promise<RuleContext[]> => {
        const commands = events.map(commandFor);
        const results = evalBatch
          ? await evalBatch(commands)
          : await Promise.all(commands.map((command) => evalScript(command.script, command.keys, command.args)));
        if (results.length !== events.length) throw new Error("Redis returned an incomplete context batch");
        return results.map((result, index) => parseContext(result, events[index]));
      },
    },
  );
}
