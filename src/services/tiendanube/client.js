import axios from 'axios'

const MAX_ATTEMPTS = 4
const PAGE_SIZE = 200
const REQUEST_TIMEOUT = 15000

// Solo lo que se usa, para no traer más datos del comprador que los necesarios
const ORDER_FIELDS = [
    'id', 'number', 'status', 'payment_status', 'currency', 'created_at',
    'subtotal', 'discount', 'total', 'products',
    'contact_name', 'contact_identification',
    'billing_name', 'billing_business_name', 'billing_customer_type', 'billing_document_type',
].join(',')

export class TiendanubeError extends Error {
    constructor(message, status) {
        super(message)
        this.status = status
    }
}

const getApiUrl = () => process.env.TIENDANUBE_API_URL || 'https://api.tiendanube.com/2026-11'
const getAuthUrl = () => process.env.TIENDANUBE_AUTH_URL || 'https://www.tiendanube.com/apps'

const getErrorMessage = (status) => {
    if ([401, 403].includes(status)) return 'Tiendanube ya no autoriza la conexión. Volvé a conectar la tienda.'
    if (status === 402) return 'Tiendanube suspendió la tienda por falta de pago.'
    if (status === 404) return 'Tiendanube no encontró lo que buscamos.'
    return 'No pudimos comunicarnos con Tiendanube. Volvé a intentarlo.'
}

// El error de axios lleva el token en los headers: se reemplaza para que nunca llegue a un log
const request = async (config, attempt = 1) => {
    try {
        return await axios({
            timeout: REQUEST_TIMEOUT,
            ...config,
            headers: { 'User-Agent': process.env.TIENDANUBE_USER_AGENT, ...config.headers },
        })
    } catch (err) {
        const status = err.response?.status
        if (status === 429 && attempt < MAX_ATTEMPTS) {
            const reset = Number(err.response.headers['x-rate-limit-reset']) || 1000
            await new Promise((resolve) => setTimeout(resolve, Math.min(reset, 5000)))
            return request(config, attempt + 1)
        }
        throw new TiendanubeError(getErrorMessage(status), status)
    }
}

const requestStore = ({ storeId, accessToken }, path, config) => request({
    ...config,
    url: `${getApiUrl()}/${storeId}${path}`,
    headers: { Authorization: `Bearer ${accessToken}` },
})

export const getAuthorizationUrl = (state) =>
    `${getAuthUrl()}/${process.env.TIENDANUBE_APP_ID}/authorize?state=${encodeURIComponent(state)}`

export const exchangeCode = async (code) => {
    let data
    try {
        ({ data } = await request({
            method: 'post',
            url: `${getAuthUrl()}/authorize/token`,
            data: {
                client_id: process.env.TIENDANUBE_APP_ID,
                client_secret: process.env.TIENDANUBE_APP_SECRET,
                grant_type: 'authorization_code',
                code,
            },
        }))
    } catch (err) {
        // Un código vencido o ya usado responde 4xx. Lo demás es un problema de conexión
        if (!(err.status >= 400 && err.status < 500)) throw err
    }
    const storeId = data?.user_id ?? data?.store_id
    if (!data?.access_token || !storeId) {
        throw new TiendanubeError('El permiso de Tiendanube venció. Volvé a conectar la tienda.', 400)
    }
    return { storeId: String(storeId), accessToken: data.access_token }
}

export const getStoreName = async (store) => {
    const { data } = await requestStore(store, '/store', { params: { fields: 'name' } })
    // El nombre viene por idioma: { es: 'Mi tienda' }
    const name = typeof data.name === 'string' ? data.name : data.name?.es || Object.values(data.name || {})[0]
    return name || `Tienda ${store.storeId}`
}

// Tiendanube invalida el token al desinstalar la app
export const isStillInstalled = async (store) => {
    try {
        await requestStore(store, '/store', { params: { fields: 'id' }, timeout: 2000 })
        return true
    } catch (err) {
        if ([401, 403, 404].includes(err.status)) return false
        throw err
    }
}

export const registerWebhook = (store, event, url) =>
    requestStore(store, '/webhooks', { method: 'post', data: { event, url } })

export const getOrders = async (store, since) => {
    const orders = []
    for (let page = 1; ; page += 1) {
        let data
        try {
            ({ data } = await requestStore(store, '/orders', {
                params: { created_at_min: since.toISOString(), fields: ORDER_FIELDS, per_page: PAGE_SIZE, page },
            }))
        } catch (err) {
            // Pedir una página que no existe responde 404, incluso la primera si no hay ventas
            if (err.status === 404) return orders
            throw err
        }
        orders.push(...data)
        if (data.length < PAGE_SIZE) return orders
    }
}

export const getOrder = async (store, orderId) => {
    const { data } = await requestStore(store, `/orders/${encodeURIComponent(orderId)}`, { params: { fields: ORDER_FIELDS } })
    return data
}
