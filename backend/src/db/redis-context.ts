import type { RuleContext, TransactionEvent } from "@vigilpay/shared";

const VELOCITY_WINDOW_MS = 60_000;
const AMOUNT_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
const AMOUNT_SAMPLE_LIMIT = 100;
const CONTEXT_TTL_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_CARD_AVERAGE = 500;

const LOAD_CONTEXT_LUA = `
local cached = redis.call('GET', KEYS[5])
if cached then return cjson.decode(cached) end

local ts = tonumber(ARGV[1])
local velocityWindow = tonumber(ARGV[2])
local amountWindow = tonumber(ARGV[3])
local eventId = ARGV[4]
local amount = tonumber(ARGV[5])
local latitude = ARGV[6]
local longitude = ARGV[7]
local deviceId = ARGV[8]
local defaultAverage = tonumber(ARGV[9])
local contextTtl = tonumber(ARGV[10])

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ts - velocityWindow)
local velocity = redis.call('ZCARD', KEYS[1])

redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ts - amountWindow)
local amountEntries = redis.call('ZRANGE', KEYS[2], 0, -1)
local amountSum = 0
for _, entry in ipairs(amountEntries) do
  local value = string.match(entry, '^.*:(.+)$')
  amountSum = amountSum + (tonumber(value) or 0)
end
local amountCount = #amountEntries
local average = defaultAverage
if amountCount > 0 then average = amountSum / amountCount end

local lastLatitude = redis.call('HGET', KEYS[3], 'lat') or ''
local lastLongitude = redis.call('HGET', KEYS[3], 'lng') or ''
local knownDevice = redis.call('SISMEMBER', KEYS[4], deviceId)
local context = { velocity, average, lastLatitude, lastLongitude, (knownDevice == 1 and 0 or 1) }

redis.call('ZADD', KEYS[1], ts, eventId)
redis.call('EXPIRE', KEYS[1], math.ceil(velocityWindow / 1000) * 2)
redis.call('ZADD', KEYS[2], ts, eventId .. ':' .. ARGV[5])
while redis.call('ZCARD', KEYS[2]) > ${AMOUNT_SAMPLE_LIMIT} do redis.call('ZPOPMIN', KEYS[2], 1) end
redis.call('SADD', KEYS[4], deviceId)
local previousTs = tonumber(redis.call('HGET', KEYS[3], 'ts') or '-1')
if ts >= previousTs then redis.call('HSET', KEYS[3], 'lat', latitude, 'lng', longitude, 'ts', ts) end
redis.call('SET', KEYS[5], cjson.encode(context), 'EX', contextTtl)
return context
`;

type EvalScript = (script: string, keys: string[], args: string[]) => Promise<unknown>;
type EvalScriptBatch = (commands: Array<{ script: string; keys: string[]; args: string[] }>) => Promise<unknown[]>;

export function createRedisContextLoader(evalScript: EvalScript, evalBatch?: EvalScriptBatch) {
  function commandFor(event: TransactionEvent) {
    const cardKey = Buffer.from(event.cardId).toString("base64url");
    const eventKey = Buffer.from(event.id).toString("base64url");
    const prefix = `vigilpay:card:${cardKey}`;
    const keys = [
      `${prefix}:velocity`,
      `${prefix}:amounts`,
      `${prefix}:last-geo`,
      `${prefix}:devices`,
      `vigilpay:event-context:${eventKey}`,
    ];
    const args = [
      String(event.ts),
      String(VELOCITY_WINDOW_MS),
      String(AMOUNT_WINDOW_MS),
      event.id,
      String(event.amount),
      String(event.geo.lat),
      String(event.geo.lng),
      event.deviceId,
      String(DEFAULT_CARD_AVERAGE),
      String(CONTEXT_TTL_SECONDS),
    ];
    return { script: LOAD_CONTEXT_LUA, keys, args };
  }

  function parseContext(result: unknown): RuleContext {
    if (!Array.isArray(result) || result.length < 5) throw new Error("Redis returned an invalid per-card context");
    const [txCount, cardAverage, latitude, longitude, isNewDevice] = result as Array<string | number>;
    const lastKnownGeo = latitude !== "" && longitude !== ""
      ? { lat: Number(latitude), lng: Number(longitude) }
      : undefined;
    return {
      txCountInWindow: Number(txCount) || 0,
      cardAvgAmount: Number(cardAverage) || DEFAULT_CARD_AVERAGE,
      lastKnownGeo,
      isNewDevice: Number(isNewDevice) === 1,
      accountAgeDays: 90,
    };
  }

  return Object.assign(
    async (event: TransactionEvent): Promise<RuleContext> => {
      const command = commandFor(event);
      return parseContext(await evalScript(command.script, command.keys, command.args));
    },
    {
      batch: async (events: TransactionEvent[]): Promise<RuleContext[]> => {
        const commands = events.map(commandFor);
        const results = evalBatch
          ? await evalBatch(commands)
          : await Promise.all(commands.map((command) => evalScript(command.script, command.keys, command.args)));
        if (results.length !== events.length) throw new Error("Redis returned an incomplete context batch");
        return results.map(parseContext);
      },
    },
  );
}
