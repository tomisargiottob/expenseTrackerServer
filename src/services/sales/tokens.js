import salesAccountModel from '../../models/invoicer/SalesAccount'
import { sleep } from '../../utils/concurrency'
import { ChannelError } from './channelRequest'

const EXPIRATION_MARGIN = 5 * 60 * 1000
// Más de lo que puede tardar un pedido con sus reintentos
const LOCK_TIME = 90 * 1000
const MAX_WAIT = 20 * 1000
const POLL_INTERVAL = 200
const TOKENS = '+accessToken +refreshToken'

const isFresh = ({ expiresAt }) => expiresAt && new Date(expiresAt).getTime() - Date.now() > EXPIRATION_MARGIN

// Solo uno lo consigue. No sirve si, desde que se leyó la cuenta, ya se renovó
const lock = ({ _id, refreshToken }) => salesAccountModel.findOneAndUpdate(
    { _id, refreshToken, $or: [{ refreshLockedUntil: null }, { refreshLockedUntil: { $lt: new Date() } }] },
    { refreshLockedUntil: new Date(Date.now() + LOCK_TIME) },
    { new: true },
).select(TOKENS)

const refresh = async (account, refreshTokens) => {
    // Si mientras tanto se volvió a conectar la cuenta, valen esos tokens y no estos
    const filter = { _id: account._id, refreshToken: account.refreshToken }
    try {
        const tokens = { ...await refreshTokens(account.refreshToken), accountId: account.accountId }
        await salesAccountModel.updateOne(filter, tokens)
        return tokens
    } catch (err) {
        await salesAccountModel.updateOne(filter, { refreshLockedUntil: null })
        throw err
    }
}

// Para los canales con un token que vence.
// Cada refresh token sirve una sola vez: si dos pedidos lo usaran a la vez, se perdería la conexión
export const createTokenRefresher = ({ channelName, reconnectMessage, refreshTokens }) => async (account) => {
    const deadline = Date.now() + MAX_WAIT
    let current = account
    while (!isFresh(current)) {
        const locked = await lock(current)
        if (locked) return refresh(locked, refreshTokens)
        current = await salesAccountModel.findOne({ _id: account._id }).select(TOKENS)
        if (!current) throw new ChannelError(reconnectMessage, 401)
        if (isFresh(current)) break
        if (Date.now() > deadline) {
            throw new ChannelError(`No pudimos comunicarnos con ${channelName}. Volvé a intentarlo.`)
        }
        await sleep(POLL_INTERVAL)
    }
    return current
}
