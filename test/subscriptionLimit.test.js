import test from 'node:test'
import assert from 'node:assert/strict'

process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token'
process.env.PRICING_BASIC = '7000'
const { default: mercadopago } = await import('../src/services/paymentService/mercadopago')
const { default: PaymentService } = await import('../src/services/paymentService/paymentService')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: organizationModel } = await import('../src/models/Organization')

const service = new PaymentService()
const user = { organization: 'org', email: 'ana@ejemplo.com' }

// Organización y suscripción en memoria, en lugar de Mongo y Mercado Pago.
let organization
let remote
let charged

const setup = (overrides = {}, status = null) => {
    organization = { _id: 'org', maxCuits: 5, freeAccount: false, createdAt: new Date('2020-01-01'), ...overrides }
    remote = { id: organization.suscriptionId, status }
}

cuitModel.count = async () => 1
organizationModel.findById = async () => ({ ...organization })
organizationModel.updateOne = async (filter, { $set = {}, $unset = {} }) => {
    if (!Object.entries(filter).every(([key, value]) => organization[key] === value)) return
    Object.assign(organization, $set)
    Object.keys($unset).forEach((key) => delete organization[key])
}
mercadopago.preapproval.create = async (preference) => {
    charged = preference.auto_recurring.transaction_amount
    remote = { id: 'new', status: 'pending' }
    return { response: { ...remote, init_point: 'link' } }
}
mercadopago.preapproval.update = async (preference) => {
    charged = preference.auto_recurring.transaction_amount
    return { response: { ...remote, init_point: 'link' } }
}
mercadopago.preapproval.get = async () => ({ response: { ...remote } })

test('no sube el límite hasta que se autoriza el pago', async () => {
    setup()
    await service.createSubscription(50, user)
    assert.equal(organization.maxCuits, 5)
    assert.deepEqual(await service.getSuscriptionData('org'), { maxCuits: 5, paymentRequired: true, cuitPrice: 7000 })
    assert.equal(organization.maxCuits, 5)

    remote.status = 'authorized'
    assert.deepEqual(await service.getSuscriptionData('org'), { maxCuits: 50, paymentRequired: false, cuitPrice: 7000 })
    assert.equal(organization.maxCuits, 50)
    assert.equal('pendingMaxCuits' in organization, false)
})

test('cambia el límite en el momento si la suscripción ya está autorizada', async () => {
    setup({ suscriptionId: 'sub', pendingMaxCuits: 20 }, 'authorized')
    await service.createSubscription(8, user)
    assert.equal(organization.maxCuits, 8)
    assert.equal('pendingMaxCuits' in organization, false)
})

test('no sube el límite al modificar una suscripción pendiente o reemplazar una pausada', async () => {
    for (const status of ['pending', 'paused']) {
        setup({ suscriptionId: 'sub' }, status)
        await service.createSubscription(50, user)
        assert.equal(organization.maxCuits, 5)
        assert.equal(organization.pendingMaxCuits, 50)
    }
})

test('habilita el límite pagado durante la prueba gratis', async () => {
    setup({ createdAt: new Date(), suscriptionId: 'sub', pendingMaxCuits: 10 }, 'pending')
    assert.deepEqual(await service.getSuscriptionData('org'), { maxCuits: 5, paymentRequired: false, cuitPrice: 7000 })
    remote.status = 'authorized'
    assert.deepEqual(await service.getSuscriptionData('org'), { maxCuits: 10, paymentRequired: false, cuitPrice: 7000 })
})

test('una falla de Mercado Pago no bloquea el ingreso durante la prueba gratis', async () => {
    setup({ createdAt: new Date(), suscriptionId: 'sub', pendingMaxCuits: 10 }, 'pending')
    const { get } = mercadopago.preapproval
    mercadopago.preapproval.get = async () => { throw new Error('sin conexión') }
    try {
        assert.deepEqual(await service.getSuscriptionData('org'), { maxCuits: 5, paymentRequired: false, cuitPrice: 7000 })
    } finally {
        mercadopago.preapproval.get = get
    }
})

test('cobra el mismo precio por cuit para cualquier cantidad', async () => {
    for (const amount of [1, 4, 5, 9, 10, 50]) {
        setup()
        await service.createSubscription(amount, user)
        assert.equal(charged, amount * 7000)
        setup({ suscriptionId: 'sub' }, 'authorized')
        await service.createSubscription(amount, user)
        assert.equal(charged, amount * 7000)
    }
})
