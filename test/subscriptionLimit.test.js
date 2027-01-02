import test from 'node:test'
import assert from 'node:assert/strict'

process.env.MERCADOPAGO_ACCESS_TOKEN = 'TEST-token'
const { default: mercadopago } = await import('../src/services/paymentService/mercadopago')
const { default: PaymentService } = await import('../src/services/paymentService/paymentService')
const { default: PaymentController } = await import('../src/controllers/payments')
const { default: requireSubscription } = await import('../src/middlewares/subscriptionMiddleware')
const { default: cuitModel } = await import('../src/models/invoicer/Cuit')
const { default: organizationModel } = await import('../src/models/Organization')
const { pricing } = await import('../src/constants/pricing')
const { getQuote } = await import('../src/utils/pricing')

const service = new PaymentService()
const controller = new PaymentController()
const user = { organization: 'org', email: 'ana@ejemplo.com' }
const MINUTE = 60 * 1000

// Organización y suscripciones en memoria, en lugar de Mongo y Mercado Pago.
let organization
let remote
let calls
let down

const setup = (overrides = {}, status = null) => {
    organization = { _id: 'org', maxCuits: 5, freeAccount: false, createdAt: new Date('2020-01-01'), ...overrides }
    remote = organization.suscriptionId ? { [organization.suscriptionId]: status } : {}
    calls = []
    down = false
}
const count = (name) => calls.filter(([call]) => call === name).length
const checkConnection = () => {
    if (down) throw Object.assign(new Error('Internal server error'), { status: 500 })
}

cuitModel.count = async () => 1
organizationModel.findById = async () => ({ ...organization })
organizationModel.updateOne = async (filter, { $set = {}, $unset = {} }) => {
    if (!Object.entries(filter).every(([key, value]) => organization[key] === value)) return
    Object.assign(organization, $set)
    Object.keys($unset).forEach((key) => delete organization[key])
}
mercadopago.preapproval.create = async (preference) => {
    calls.push(['create', preference])
    checkConnection()
    remote.new = preference.status
    return { response: { id: 'new', status: 'pending', init_point: 'link' } }
}
mercadopago.preapproval.update = async (preference) => {
    calls.push(['update', preference])
    checkConnection()
    if (preference.status) remote[preference.id] = preference.status
    return { response: { id: preference.id, status: remote[preference.id], init_point: 'link' } }
}
mercadopago.preapproval.get = async (id) => {
    calls.push(['get', id])
    checkConnection()
    if (!remote[id]) throw Object.assign(new Error('The preapproval does not exist'), { status: 404 })
    return { response: { id, status: remote[id] } }
}

const run = async (handler, body = {}) => {
    const res = {
        locals: { user },
        statusCode: 200,
        status(code) { this.statusCode = code; return this },
        json(data) { this.data = data; return this },
        end() { return this },
    }
    let passed = false
    await handler({ body }, res, () => { passed = true })
    return { status: res.statusCode, data: res.data, passed }
}
const subscribe = (body) => run(controller.createPayment.bind(controller), body)
const stop = () => run(controller.pauseSuscription.bind(controller))
const invoice = () => run(requireSubscription)

test('no sube el límite hasta que se autoriza el pago', async () => {
    setup()
    await service.createSubscription(50, user)
    assert.equal(organization.maxCuits, 5)
    const data = { maxCuits: 5, paymentRequired: true, hasSubscription: false, payerEmail: 'ana@ejemplo.com', pricing }
    assert.deepEqual(await service.getSuscriptionData('org'), data)
    assert.equal(organization.maxCuits, 5)

    remote.new = 'authorized'
    assert.deepEqual(await service.getSuscriptionData('org'), { ...data, maxCuits: 50, paymentRequired: false, hasSubscription: true })
    assert.equal(organization.maxCuits, 50)
    assert.equal('pendingMaxCuits' in organization, false)
})

test('cambia el límite en el momento si la suscripción ya está autorizada', async () => {
    setup({ suscriptionId: 'sub', pendingMaxCuits: 20 }, 'authorized')
    await service.createSubscription(8, user)
    assert.equal(organization.maxCuits, 8)
    assert.equal('pendingMaxCuits' in organization, false)
    assert.equal(count('create'), 0)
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
    const before = await service.getSuscriptionData('org')
    assert.deepEqual([before.maxCuits, before.paymentRequired, before.hasSubscription], [5, false, false])
    remote.sub = 'authorized'
    const after = await service.getSuscriptionData('org')
    assert.deepEqual([after.maxCuits, after.paymentRequired, after.hasSubscription], [10, false, true])
})

test('cobra según el plan y habilita todos los cuit que incluye, al suscribirse y al cambiar la cantidad', async () => {
    for (const [amount, price, cuits] of [
        [1, 7000, 1],
        [2, 14000, 2],
        [4, 28000, 4],
        [5, 29999, 5],
        [10, 34999, 10],
        [24, 48999, 24],
        [25, 50000, 30],
        [30, 50000, 30],
        [31, 51000, 31],
        [40, 60000, 40],
        [49, 69000, 49],
        [50, 69999, 50],
        [60, 79999, 60],
        [500, 519999, 500],
    ]) {
        for (const [overrides, status, limit] of [[{}, null, 'pendingMaxCuits'], [{ suscriptionId: 'sub' }, 'authorized', 'maxCuits']]) {
            setup(overrides, status)
            await service.createSubscription(amount, user)
            const [, { auto_recurring, reason }] = calls.at(-1)
            assert.equal(auto_recurring.transaction_amount, price, `${amount} CUIT`)
            assert.equal(reason, `Suscripción de ${cuits} CUIT`)
            assert.equal(organization[limit], cuits)
        }
    }
})

test('sumar un cuit nunca baja el precio ni la cantidad habilitada', () => {
    for (let amount = 2; amount <= pricing.maxCuits; amount += 1) {
        const [previous, current] = [getQuote(amount - 1), getQuote(amount)]
        assert.ok(current.price >= previous.price, `${amount} CUIT`)
        assert.ok(current.cuits >= Math.max(previous.cuits, amount), `${amount} CUIT`)
    }
})

test('rechaza una cantidad inválida sin llamar a Mercado Pago', async () => {
    for (const cuitAmount of [undefined, null, 0, -1, 1.5, 501, 'abc', '5', [5]]) {
        setup({ suscriptionId: 'sub' }, 'authorized')
        const { status, data } = await subscribe({ cuitAmount })
        assert.equal(status, 400)
        assert.match(data.message, /entre 1 y 500/)
        assert.equal(calls.length, 0)
        assert.equal(organization.maxCuits, 5)
    }
})

test('usa el correo de Mercado Pago que indicó el cliente y la organización como referencia', async () => {
    setup()
    assert.equal((await subscribe({ cuitAmount: 1, payerEmail: ' Pagos@Ejemplo.com ' })).status, 200)
    const [, preference] = calls.at(-1)
    assert.equal(preference.payer_email, 'pagos@ejemplo.com')
    assert.equal(preference.external_reference, 'org')
    assert.equal(organization.suscriptionEmail, 'pagos@ejemplo.com')

    setup()
    assert.equal((await subscribe({ cuitAmount: 1, payerEmail: 'pagos@' })).status, 400)
    assert.equal((await subscribe({ cuitAmount: 1, payerEmail: { $ne: '' } })).status, 400)
    assert.equal(calls.length, 0)
})

test('una suscripción pendiente se reemplaza solo si cambia el correo', async () => {
    setup({ suscriptionId: 'sub' }, 'pending')
    await subscribe({ cuitAmount: 2, payerEmail: 'ANA@ejemplo.com' })
    assert.equal(count('create'), 0)
    assert.equal(organization.suscriptionId, 'sub')

    await subscribe({ cuitAmount: 2, payerEmail: 'pagos@ejemplo.com' })
    assert.equal(remote.sub, 'cancelled')
    assert.equal(organization.suscriptionId, 'new')
})

test('al volver a suscribirse cancela la pausada antes de crear otra', async () => {
    setup({ suscriptionId: 'sub' }, 'paused')
    await subscribe({ cuitAmount: 2 })
    assert.deepEqual(calls.map(([call]) => call), ['get', 'update', 'create'])
    assert.equal(remote.sub, 'cancelled')

    setup({ suscriptionId: 'sub' }, 'paused')
    const { update } = mercadopago.preapproval
    mercadopago.preapproval.update = async () => { throw new Error('Cannot cancel') }
    try {
        assert.equal((await subscribe({ cuitAmount: 2 })).status, 500)
        assert.equal(count('create'), 0)
        assert.equal(organization.suscriptionId, 'sub')
    } finally {
        mercadopago.preapproval.update = update
    }
})

test('crea una suscripción nueva si la anterior ya no existe en Mercado Pago', async () => {
    setup({ suscriptionId: 'old' })
    assert.equal((await service.getSuscriptionData('org')).paymentRequired, true)
    assert.equal((await subscribe({ cuitAmount: 1 })).status, 200)
    assert.equal(organization.suscriptionId, 'new')
})

test('detener corta el acceso en el momento y sin suscripción activa explica por qué no se puede', async () => {
    setup({ suscriptionId: 'sub' }, 'authorized')
    assert.equal((await invoice()).passed, true)
    assert.equal((await stop()).status, 204)
    assert.equal(remote.sub, 'paused')
    assert.equal((await invoice()).status, 402)

    for (const [overrides, status] of [[{ createdAt: new Date() }, null], [{ suscriptionId: 'sub' }, 'pending'], [{ suscriptionId: 'sub' }, 'paused']]) {
        setup(overrides, status)
        const response = await stop()
        assert.equal(response.status, 400)
        assert.match(response.data.message, /No tenés una suscripción activa/)
        assert.equal(count('update'), 0)
    }
})

test('los errores de Mercado Pago no llegan al usuario', async () => {
    setup({ suscriptionId: 'sub' }, 'authorized')
    down = true
    for (const response of [await subscribe({ cuitAmount: 1 }), await stop()]) {
        assert.equal(response.status, 500)
        assert.match(response.data.message, /^No se pudo/)
    }
})

test('solo se factura en la prueba, con cuenta gratuita o con la suscripción autorizada', async () => {
    for (const [overrides, status, allowed] of [
        [{ createdAt: new Date() }, null, true],
        [{ freeAccount: true }, null, true],
        [{ suscriptionId: 'sub' }, 'authorized', true],
        [{}, null, false],
        [{ suscriptionId: 'sub' }, 'pending', false],
        [{ suscriptionId: 'sub' }, 'paused', false],
        [{ suscriptionId: 'sub' }, 'cancelled', false],
    ]) {
        setup(overrides, status)
        const response = await invoice()
        assert.equal(response.passed, allowed, `${JSON.stringify(overrides)} ${status}`)
        assert.equal(response.status, allowed ? 200 : 402)
    }
})

test('al facturar solo reutiliza un estado autorizado reciente', async () => {
    setup({ suscriptionId: 'sub' }, 'authorized')
    await invoice()
    await invoice()
    assert.equal(count('get'), 1)

    remote.sub = 'paused'
    organization.suscriptionCheckedAt = new Date(Date.now() - 11 * MINUTE)
    assert.equal((await invoice()).status, 402)
    // Al volver de pagar no hay que esperar
    remote.sub = 'authorized'
    assert.equal((await invoice()).passed, true)
})

test('una falla de Mercado Pago no deja afuera a quien venía pagando', async () => {
    const old = new Date('2020-01-01')
    for (const [suscriptionStatus, allowed] of [['authorized', true], [undefined, true], ['paused', false], ['pending', false]]) {
        setup({ suscriptionId: 'sub', suscriptionStatus, suscriptionCheckedAt: old })
        down = true
        assert.equal((await service.getSuscriptionData('org')).paymentRequired, !allowed)
        assert.equal((await invoice()).passed, allowed)
    }
    setup({ createdAt: new Date(), suscriptionId: 'sub', suscriptionStatus: 'pending', pendingMaxCuits: 10 }, 'pending')
    down = true
    const { maxCuits, paymentRequired } = await service.getSuscriptionData('org')
    assert.deepEqual([maxCuits, paymentRequired], [5, false])
})

test('si Mercado Pago no responde, deja de esperar', async () => {
    setup({ suscriptionId: 'sub', suscriptionStatus: 'authorized' }, 'authorized')
    const { get } = mercadopago.preapproval
    const { setTimeout: realSetTimeout } = globalThis
    mercadopago.preapproval.get = () => new Promise(() => {})
    globalThis.setTimeout = (callback) => realSetTimeout(callback, 5)
    try {
        assert.equal((await service.getSuscriptionData('org')).paymentRequired, false)
    } finally {
        globalThis.setTimeout = realSetTimeout
        mercadopago.preapproval.get = get
    }
})
