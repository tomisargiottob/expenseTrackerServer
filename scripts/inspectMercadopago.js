// Muestra cómo informa Mercado Pago los cobros de una cuenta real, para confirmar lo que su documentación no dice.
// Solo consulta: no emite facturas ni toca la base de datos. No muestra nombres, documentos ni importes.
//
// Los tokens van en variables de entorno, para que no queden en el historial de la terminal:
//   MERCADOPAGO_SELLER_TOKEN                           Access Token de producción de la cuenta que cobra
//   TIENDANUBE_STORE_ID, TIENDANUBE_STORE_TOKEN        Opcionales: una tienda que cobra con esa cuenta
//
// npm run inspect-mercadopago [-- --days 90]
import axios from 'axios'
import dotenv from 'dotenv'
import { isInvoiceable, isTransfer } from '../src/services/mercadopago/paymentToInvoice'

dotenv.config()

const PAGE_SIZE = 50
const MAX_PAGES = 20
const MAX_GROUPS = 40

const { MERCADOPAGO_SELLER_TOKEN: token, TIENDANUBE_STORE_ID: storeId, TIENDANUBE_STORE_TOKEN: storeToken } = process.env
const apiUrl = process.env.MERCADOPAGO_API_URL || 'https://api.mercadopago.com'
const storeUrl = process.env.TIENDANUBE_API_URL || 'https://api.tiendanube.com/2026-11'
const args = process.argv.slice(2)
const days = Number(args[args.indexOf('--days') + 1]) || 90

// El error de axios lleva el token: solo se muestra el código
const get = async (url, params, headers = { Authorization: `Bearer ${token}` }) => {
    try {
        return await axios.get(url, { params, headers, timeout: 20000 })
    } catch (err) {
        return { status: err.response?.status || err.code, data: null }
    }
}

const until = new Date()
const range = {
    range: 'date_approved', begin_date: new Date(until - days * 24 * 60 * 60 * 1000).toISOString(), end_date: until.toISOString(),
    sort: 'date_approved', criteria: 'desc',
}
const search = (params) => get(`${apiUrl}/v1/payments/search`, { ...range, ...params })
const countBy = (items, getKey) => {
    const groups = new Map()
    items.forEach((item) => groups.set(getKey(item), [...(groups.get(getKey(item)) || []), item]))
    return [...groups].sort(([, prev], [, next]) => next.length - prev.length)
}

const showPayments = (payments, accountId) => {
    console.log('\nTIPOS DE COBRO (operación | medio | método | origen | orden | estado)')
    const getKey = (payment) => [
        payment.operation_type, payment.payment_type_id, payment.payment_method_id, payment.point_of_interaction?.type, payment.order?.type, payment.status,
    ].map((value) => value ?? '-').join(' | ')
    countBy(payments, getKey).slice(0, MAX_GROUPS).forEach(([key, items]) => {
        const count = (condition) => items.filter(condition).length
        console.log(`${key}: ${items.length}`)
        console.log(`    se muestran ${count((item) => isInvoiceable(item, { accountId }))}, transferencias ${count(isTransfer)}`
            + ` | con nombre ${count(({ payer }) => payer?.first_name)}, con documento ${count(({ payer }) => payer?.identification?.number)}`
            + ` (${[...new Set(items.map(({ payer }) => payer?.identification?.type).filter(Boolean))].join(', ') || 'sin tipo'})`
            + `, el pagador es la misma cuenta ${count(({ payer }) => String(payer?.id) === accountId)}`)
    })
    const withShipping = payments.filter(({ shipping_amount: shipping }) => Number(shipping) > 0)
    const includesShipping = withShipping.filter(({ transaction_amount: amount, transaction_details: details }) =>
        Number(details?.total_paid_amount) === Number(amount))
    console.log(`\nCon envío: ${withShipping.length}. El importe ya lo incluye en ${includesShipping.length}`)
}

const showLimits = async (total) => {
    console.log('\nLÍMITES DE LA BÚSQUEDA')
    for (const params of [{ limit: 100, offset: 0 }, { limit: 1000, offset: 0 }, { limit: 50, offset: 4950 }, { limit: 50, offset: 10000 }]) {
        const { status, data } = await search(params)
        console.log(`limit ${params.limit}, offset ${params.offset}: ${status}, ${data?.results?.length ?? 0} resultados de ${total}`)
    }
}

const showStore = async (payments) => {
    console.log('\nTIENDANUBE')
    if (!storeId || !storeToken) return console.log('Sin revisar: faltan TIENDANUBE_STORE_ID y TIENDANUBE_STORE_TOKEN')
    const { status, data } = await get(
        `${storeUrl}/${storeId}/orders`,
        { created_at_min: range.begin_date, per_page: 200, fields: 'id,number,payment_status,gateway,gateway_name,gateway_id' },
        { Authorization: `Bearer ${storeToken}`, 'User-Agent': process.env.TIENDANUBE_USER_AGENT || 'Facturama' },
    )
    if (!data) return console.log(`No se pudieron leer los pedidos: ${status}`)
    const ids = new Set(payments.map(({ id }) => String(id)))
    const references = new Set(payments.map(({ external_reference: reference }) => reference).filter(Boolean).map(String))
    countBy(data.filter(({ payment_status: paid }) => paid === 'paid'), ({ gateway, gateway_name: name }) => `${gateway} (${name})`).forEach(([key, orders]) => {
        const count = (condition) => orders.filter(condition).length
        console.log(`${key}: ${orders.length} pedidos pagados`)
        console.log(`    gateway_id es un cobro de esta cuenta en ${count(({ gateway_id: id }) => ids.has(String(id)))}`
            + ` | external_reference coincide con el pedido en ${count(({ id, number }) => references.has(String(id)) || references.has(String(number)))}`
            + ` | gateway_id vacío en ${count(({ gateway_id: id }) => !id)}, ejemplo: ${orders[0].gateway_id}`)
    })
}

if (!token) {
    console.error('Falta MERCADOPAGO_SELLER_TOKEN')
    process.exit(1)
}
const { status, data: user } = await get(`${apiUrl}/users/me`)
if (!user) {
    console.error(`Mercado Pago rechazó el token: ${status}`)
    process.exit(1)
}
const accountId = String(user.id)
console.log(`Cuenta de ${user.site_id}, últimos ${days} días`)

const payments = []
let total = 0
for (let page = 0; page < MAX_PAGES; page += 1) {
    const { status: searchStatus, data } = await search({ 'collector.id': accountId, limit: PAGE_SIZE, offset: page * PAGE_SIZE })
    if (!data) {
        console.error(`La búsqueda respondió ${searchStatus}`)
        break
    }
    total = data.paging?.total ?? 0
    payments.push(...(data.results || []))
    if (payments.length >= total || !data.results?.length) break
}
console.log(`Se leyeron ${payments.length} de ${total} cobros`)
showPayments(payments, accountId)
await showLimits(total)
await showStore(payments)
