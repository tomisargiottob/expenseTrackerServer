import { MERCADOPAGO } from '../../constants/salesChannels'
import { mapWithLimit } from '../../utils/concurrency'
import { ChannelError, createRequest } from '../sales/channelRequest'
import { getCodeChallenge, getCodeVerifier, parseTokens } from '../sales/oauth'

const SITE = 'MLA'
const PAGE_SIZE = 50
const PARALLEL_PAGES = 5
const MAX_PAYMENTS = 5000

const getApiUrl = () => process.env.MERCADOPAGO_API_URL || 'https://api.mercadopago.com'
const getAuthUrl = () => process.env.MERCADOPAGO_AUTH_URL || 'https://auth.mercadopago.com'

export const RECONNECT_MESSAGE = 'Mercado Pago ya no autoriza la conexión. Volvé a conectar la cuenta.'

const getErrorMessage = (status) => {
    if ([401, 403].includes(status)) return RECONNECT_MESSAGE
    if (status === 404) return 'Mercado Pago no encontró lo que buscamos.'
    if (status === 429) return 'Mercado Pago recibió demasiadas consultas. Esperá un minuto y volvé a intentarlo.'
    return 'No pudimos comunicarnos con Mercado Pago. Volvé a intentarlo.'
}

const request = createRequest({ getErrorMessage, getRetryDelay: (response, attempt) => 1000 * attempt })

const get = async ({ accessToken }, path, config) => {
    const { data } = await request({
        ...config,
        url: `${getApiUrl()}${path}`,
        headers: { Authorization: `Bearer ${accessToken}` },
    })
    return data
}

export const getAuthorizationUrl = (state, nonce) => `${getAuthUrl()}/authorization?${new URLSearchParams({
    response_type: 'code',
    platform_id: 'mp',
    client_id: process.env.MERCADOPAGO_APP_ID,
    redirect_uri: process.env.MERCADOPAGO_REDIRECT_URI,
    state,
    code_challenge: getCodeChallenge(MERCADOPAGO, nonce),
    code_challenge_method: 'S256',
})}`

const requestToken = async (params) => {
    const { data } = await request({
        method: 'post',
        url: `${getApiUrl()}/oauth/token`,
        data: {
            client_id: process.env.MERCADOPAGO_APP_ID,
            client_secret: process.env.MERCADOPAGO_APP_SECRET,
            ...params,
        },
    })
    return parseTokens(data)
}

export const exchangeCode = async ({ code, nonce }) => {
    let tokens
    try {
        tokens = await requestToken({
            grant_type: 'authorization_code',
            code,
            redirect_uri: process.env.MERCADOPAGO_REDIRECT_URI,
            code_verifier: getCodeVerifier(MERCADOPAGO, nonce),
        })
    } catch (err) {
        // Un código vencido o ya usado. Lo demás es un problema de conexión o de configuración
        if (err.code === 'invalid_grant') {
            throw new ChannelError('El permiso de Mercado Pago venció. Volvé a conectar la cuenta.', 400)
        }
        throw err
    }
    // Sin él la conexión se cortaría a los seis meses
    if (!tokens.accessToken || !tokens.refreshToken) {
        console.error('Mercado Pago no devolvió refresh_token: revisar que la aplicación tenga el permiso offline_access')
        throw new ChannelError('No se pudo completar la conexión con Mercado Pago.', 502)
    }
    return tokens
}

export const refreshTokens = async (refreshToken) => {
    try {
        return await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken })
    } catch (err) {
        if (err.code === 'invalid_grant') throw new ChannelError(RECONNECT_MESSAGE, 401)
        throw err
    }
}

export const getAccountName = async (account) => {
    const { nickname, site_id: site } = await get(account, '/users/me')
    if (site !== SITE) throw new ChannelError('La cuenta no es de Mercado Pago Argentina.', 400)
    return nickname || `Cuenta ${account.accountId}`
}

export const getPayments = async (account, since) => {
    // La misma fecha final en todas las páginas: un cobro nuevo no corre a los demás de lugar
    const until = new Date()
    const search = (offset) => get(account, '/v1/payments/search', {
        params: {
            'collector.id': account.accountId,
            range: 'date_approved',
            begin_date: since.toISOString(),
            end_date: until.toISOString(),
            sort: 'date_approved',
            criteria: 'desc',
            limit: PAGE_SIZE,
            offset,
        },
    })
    const first = await search(0)
    const total = first.paging?.total || 0
    // Mostrar solo una parte haría creer que están todos
    if (total > MAX_PAYMENTS) throw new ChannelError('Hay demasiados cobros en este período. Elegí uno más corto.', 400)
    const offsets = []
    for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) offsets.push(offset)
    const pages = await mapWithLimit(offsets, PARALLEL_PAGES, search)
    const payments = [first, ...pages].flatMap(({ results }) => results || [])
    return [...new Map(payments.map((payment) => [String(payment.id), payment])).values()]
}

export const getPayment = (account, paymentId) => get(account, `/v1/payments/${paymentId}`)
