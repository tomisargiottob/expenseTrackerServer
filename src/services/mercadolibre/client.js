import { createHash, createHmac } from 'crypto'
import { ChannelError, createRequest } from '../sales/channelRequest'
import { mapWithLimit } from '../../utils/concurrency'

const SITE = 'MLA'
const PAGE_SIZE = 50
const PARALLEL_PAGES = 5
const MAX_ORDERS = 5000

const getApiUrl = () => process.env.MERCADOLIBRE_API_URL || 'https://api.mercadolibre.com'
const getAuthUrl = () => process.env.MERCADOLIBRE_AUTH_URL || 'https://auth.mercadolibre.com.ar'

export const RECONNECT_MESSAGE = 'Mercado Libre ya no autoriza la conexión. Volvé a conectar la cuenta.'

const getErrorMessage = (status) => {
    if ([401, 403].includes(status)) return RECONNECT_MESSAGE
    if (status === 404) return 'Mercado Libre no encontró lo que buscamos.'
    if (status === 429) return 'Mercado Libre recibió demasiadas consultas. Esperá un minuto y volvé a intentarlo.'
    return 'No pudimos comunicarnos con Mercado Libre. Volvé a intentarlo.'
}

const request = createRequest({ getErrorMessage, getRetryDelay: (response, attempt) => 1000 * attempt })

const get = async ({ accessToken }, path, { headers, ...config } = {}) => {
    const { data } = await request({
        ...config,
        url: `${getApiUrl()}${path}`,
        headers: { ...headers, Authorization: `Bearer ${accessToken}` },
    })
    return data
}

// Para los recursos que pueden no existir
const getOptional = async (...params) => {
    try {
        return await get(...params)
    } catch (err) {
        if (err.status === 404) return null
        throw err
    }
}

// PKCE: sale de un dato firmado en `state` y de una clave del servidor, así no hay que guardarlo
const getCodeVerifier = (nonce) =>
    createHmac('sha256', process.env.JWT_SECRET_KEY).update(`mercadolibre:${nonce}`).digest('base64url')

export const getAuthorizationUrl = (state, nonce) => `${getAuthUrl()}/authorization?${new URLSearchParams({
    response_type: 'code',
    client_id: process.env.MERCADOLIBRE_APP_ID,
    redirect_uri: process.env.MERCADOLIBRE_REDIRECT_URI,
    state,
    code_challenge: createHash('sha256').update(getCodeVerifier(nonce)).digest('base64url'),
    code_challenge_method: 'S256',
})}`

const requestToken = async (params) => {
    const { data } = await request({
        method: 'post',
        url: `${getApiUrl()}/oauth/token`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        data: new URLSearchParams({
            client_id: process.env.MERCADOLIBRE_APP_ID,
            client_secret: process.env.MERCADOLIBRE_APP_SECRET,
            ...params,
        }).toString(),
    })
    return {
        accountId: String(data.user_id),
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: new Date(Date.now() + Number(data.expires_in) * 1000),
        refreshLockedUntil: null,
    }
}

export const exchangeCode = async ({ code, nonce }) => {
    let tokens
    try {
        tokens = await requestToken({
            grant_type: 'authorization_code',
            code,
            redirect_uri: process.env.MERCADOLIBRE_REDIRECT_URI,
            code_verifier: getCodeVerifier(nonce),
        })
    } catch (err) {
        if (err.code === 'invalid_operator_user_id') {
            throw new ChannelError('Entraste a Mercado Libre como colaborador. Conectá la cuenta con el usuario principal.', 400)
        }
        // Un código vencido o ya usado. Lo demás es un problema de conexión o de configuración
        if (err.code === 'invalid_grant') {
            throw new ChannelError('El permiso de Mercado Libre venció. Volvé a conectar la cuenta.', 400)
        }
        throw err
    }
    // Sin él la conexión se cortaría en unas horas
    if (!tokens.accessToken || !tokens.refreshToken) {
        console.error('Mercado Libre no devolvió refresh_token: revisar que la aplicación tenga acceso offline')
        throw new ChannelError('No se pudo completar la conexión con Mercado Libre.', 502)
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

export const getNickname = async (account) => {
    const { nickname, site_id: site } = await get(account, '/users/me')
    if (site !== SITE) throw new ChannelError('La cuenta no es de Mercado Libre Argentina.', 400)
    return nickname || `Cuenta ${account.accountId}`
}

const searchOrders = async (account, since, filters) => {
    const search = (offset) => get(account, '/orders/search', {
        params: {
            seller: account.accountId,
            'order.date_created.from': since.toISOString().replace('Z', '-00:00'),
            sort: 'date_desc',
            limit: PAGE_SIZE,
            offset,
            ...filters,
        },
    })
    const first = await search(0)
    const total = first.paging?.total || 0
    // Mostrar solo una parte haría creer que están todas
    if (total > MAX_ORDERS) throw new ChannelError('Hay demasiadas ventas en este período. Elegí uno más corto.', 400)
    const offsets = []
    for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) offsets.push(offset)
    const pages = await mapWithLimit(offsets, PARALLEL_PAGES, search)
    return [first, ...pages].flatMap(({ results }) => results || [])
}

export const getOrders = async (account, since) => {
    // La búsqueda de un vendedor deja afuera las canceladas, que hacen falta para avisar si ya se facturaron
    const orders = await Promise.all([
        searchOrders(account, since),
        searchOrders(account, since, { 'order.status': 'cancelled' }),
    ])
    // Si entra una venta mientras se leen las páginas, alguna puede venir repetida
    return [...new Map(orders.flat().map((order) => [String(order.id), order])).values()]
}

export const getPack = (account, packId) => getOptional(account, `/packs/${packId}`)
export const getOrder = (account, orderId) => get(account, `/orders/${orderId}`)

export const getBillingInfo = async (account, billingInfoId) => {
    const data = await getOptional(account, `/orders/billing-info/${SITE}/${encodeURIComponent(billingInfoId)}`)
    return data?.buyer?.billing_info
}

// Lo que pagó el comprador. undefined si Mercado Libre no lo informa
export const getShippingCost = async (account, shipmentId) => {
    const data = await getOptional(account, `/shipments/${shipmentId}/costs`, { headers: { 'x-format-new': 'true' } })
    const cost = data?.receiver?.cost
    return typeof cost === 'number' ? cost : undefined
}

// undefined si Mercado Libre no deja consultarlo
export const hasFiscalDocument = async (account, packId) => {
    try {
        const data = await getOptional(account, `/packs/${packId}/fiscal_documents`)
        return Boolean(data?.fiscal_documents?.length)
    } catch (err) {
        if (err.status >= 400 && err.status < 500 && ![401, 429].includes(err.status)) return undefined
        throw err
    }
}
