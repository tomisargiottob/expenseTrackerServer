import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import forge from 'node-forge'
import AFIPService from '../src/services/AFIPService'
import CuitController from '../src/controllers/invoicer/cuit'
import AFIPController from '../src/controllers/invoicer/AFIPController'
import CuitService from '../src/services/cuitService'
import cuitModel from '../src/models/invoicer/Cuit'
import cuitTokenModel from '../src/models/invoicer/CuitTokens'
import delegatedTicketModel from '../src/models/invoicer/DelegatedTicket'
import organizationModel from '../src/models/Organization'
import userModel from '../src/models/User'
import { getDelegatedTicket } from '../src/services/delegatedTicket'
import { approveDelegation } from '../src/services/delegationApproval'

const MINUTE = 60 * 1000
const minutesAgo = (minutes) => new Date(Date.now() - minutes * MINUTE)

const keys = forge.pki.rsa.generateKeyPair(1024)
const certificate = forge.pki.createCertificate()
certificate.publicKey = keys.publicKey
certificate.serialNumber = '01'
certificate.validity.notAfter.setFullYear(certificate.validity.notBefore.getFullYear() + 1)
certificate.setSubject([{ name: 'commonName', value: 'test' }])
certificate.setIssuer([{ name: 'commonName', value: 'test' }])
certificate.sign(keys.privateKey, forge.md.sha256.create())
const pem = forge.pki.certificateToPem(certificate)

// ARCA falso: /login entrega tickets y /service responde el último comprobante
let logins
let loginFails
let serviceXml
let relations
const envelope = (body) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`
const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        res.setHeader('Content-Type', 'text/xml; charset=utf-8')
        res.setHeader('Connection', 'close')
        if (req.url.startsWith('/login')) {
            logins += 1
            if (loginFails) {
                res.statusCode = 500
                return res.end(envelope('<soap:Fault><faultcode>coe.alreadyAuthenticated</faultcode><faultstring>ya posee un TA valido</faultstring></soap:Fault>'))
            }
            const ticket = `<loginTicketResponse><header><expirationTime>${new Date(Date.now() + 720 * MINUTE).toISOString()}</expirationTime></header><credentials><token>MASTER-TOKEN-${logins}</token><sign>MASTER-SIGN</sign></credentials></loginTicketResponse>`
            return res.end(envelope(`<loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov"><loginCmsReturn>${ticket.replace(/</g, '&lt;')}</loginCmsReturn></loginCmsResponse>`))
        }
        serviceXml = body
        const error = '<Errors><Err><Code>600</Code><Msg>ValidacionDeToken: No aparecio CUIT en lista de relaciones: 20111111112</Msg></Err></Errors>'
        return res.end(envelope(`<FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECompUltimoAutorizadoResult><CbteNro>${relations ? 41 : 0}</CbteNro>${relations ? '' : error}</FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>`))
    })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
server.unref()
const url = `http://127.0.0.1:${server.address().port}`

let savedTicket
let cuit
delegatedTicketModel.findOne = async () => savedTicket
delegatedTicketModel.updateOne = async (_, ticket) => { savedTicket = ticket }
cuitModel.findOne = async () => cuit
cuitTokenModel.findOne = async () => ({
    expirationTime: new Date(Date.now() + MINUTE), toJSON: () => ({ token: 'own', sign: 'own-sign' }),
})

const setup = ({ ticket, ...overrides } = {}) => {
    process.env.AFIP_ENVIRONMENT = 'testing'
    process.env.AFIP_LOGIN_ENDPOINT_TESTING = `${url}/login`
    process.env.AFIP_SERVICE_TESTING = `${url}/service`
    process.env.ARCA_CERTIFICATE = pem
    process.env.ARCA_PRIVATE_KEY = forge.pki.privateKeyToPem(keys.privateKey)
    logins = 0
    loginFails = false
    relations = true
    serviceXml = undefined
    savedTicket = ticket
    cuit = {
        _id: 'cuit', cuit: '20-11111111-2', salePoint: '00003', registerType: 'MONOTRIBUTO',
        delegated: true, delegationApprovedAt: minutesAgo(30), ...overrides,
    }
}
const storedTicket = (minutes, overrides) => ({
    token: 'saved', sign: 'saved-sign', requestedAt: minutesAgo(minutes), expirationTime: new Date(Date.now() + 600 * MINUTE), ...overrides,
})

const call = async (action, { params = {}, body = {} } = {}) => {
    const res = { locals: { user: { organization: 'org' } } }
    res.status = (status) => { res.statusCode = status; return res }
    res.json = (data) => { res.body = data; return res }
    await action({ params, body, query: {} }, res)
    return res
}

test('a delegated CUIT cannot invoice until its delegation is approved', async () => {
    setup({ delegationApprovedAt: undefined })
    const service = new AFIPService()
    await assert.rejects(service.getCuitToken('cuit', 'org'), /Todavía no confirmamos/)
    await assert.rejects(service.getNextInvoiceNumber('cuit', 'org', 'C'), /Todavía no confirmamos/)
    await assert.rejects(service.createAFIPInvoice('cuit', 'org', {
        invoiceType: 'C', destinataryDocumentType: '96', destinataryDocument: '11111111', items: [],
    }), /Todavía no confirmamos/)
    assert.equal(logins, 0)
    assert.equal(serviceXml, undefined)
})

test('login checks the delegation and never returns the shared ticket', async () => {
    setup()
    const { statusCode, body } = await call(AFIPController.getCMSToken, { params: { id: 'cuit', organizationId: 'org' } })
    assert.equal(statusCode, 200)
    assert.deepEqual(Object.keys(body), ['expirationTime'])
    assert.doesNotMatch(JSON.stringify(body), /MASTER/)
    assert.match(serviceXml, /MASTER-TOKEN-1/)
    assert.match(serviceXml, /Cuit>20111111112</)
})

test('login explains that ARCA does not know the delegation', async () => {
    setup()
    relations = false
    const { statusCode, body } = await call(AFIPController.getCMSToken, { params: { id: 'cuit', organizationId: 'org' } })
    assert.equal(statusCode, 400)
    assert.match(body.message, /ARCA no reconoce la delegación/)
})

test('a CUIT with its own certificate keeps its own ticket', async () => {
    setup({ delegated: false })
    assert.deepEqual(await new AFIPService().login('cuit', 'org'), { token: 'own', sign: 'own-sign' })
    assert.equal(logins, 0)
})

test('asking to switch to delegation keeps the certificate working until it is approved', async () => {
    setup({ delegated: false })
    const updates = []
    const { findOne, updateOne } = cuitModel
    cuitModel.findOne = () => {
        const found = Promise.resolve(cuit && { ...cuit, toJSON: () => ({ ...cuit }) })
        found.select = () => found
        return found
    }
    cuitModel.updateOne = async (filter, update) => { updates.push([filter, update]) }
    try {
        const request = () => call(CuitController.requestDelegation, { params: { id: 'cuit' }, body: { delegated: true, delegationApprovedAt: new Date() } })
        assert.equal((await request()).statusCode, 200)
        const [filter, update] = updates[0]
        assert.equal(filter.organization, 'org')
        assert.deepEqual(filter.delegated, { $ne: true })
        assert.deepEqual(Object.keys(update), ['delegationRequestedAt'])

        cuit.delegationRequestedAt = new Date()
        assert.equal((await new AFIPService().login('cuit', 'org')).token, 'own')

        cuit.cuit = '20-1-2'
        assert.equal((await request()).statusCode, 400)
        cuit = null
        assert.equal((await request()).statusCode, 404)
        delete process.env.ARCA_PRIVATE_KEY
        assert.equal((await request()).statusCode, 503)
        assert.equal(updates.length, 1)
    } finally {
        Object.assign(cuitModel, { findOne, updateOne })
    }
})

test('approving needs the CUIT and an email of its own account', async () => {
    const { find, updateOne } = cuitModel
    const updates = []
    cuitModel.find = () => ({ select: async () => [{ _id: 'cuit', cuit: '20-11111111-2', fullname: 'Ana', organization: 'org', delegated: false }] })
    userModel.find = () => ({ select: async () => [{ email: 'Ana@example.com', organization: 'org' }, { email: 'otro@example.com', organization: 'other' }] })
    cuitModel.updateOne = async (...args) => { updates.push(args) }
    try {
        await assert.rejects(approveDelegation('20111111112', 'otro@example.com'), /no tiene ese CUIT/)
        await assert.rejects(approveDelegation('20222222223', 'ana@example.com'), /no tiene ese CUIT/)
        assert.equal(updates.length, 0)
        assert.equal((await approveDelegation('20111111112', 'ana@example.com')).hasCertificate, true)
        const [filter, { $set, $unset }] = updates[0]
        assert.deepEqual(filter, { _id: 'cuit' })
        assert.equal($set.delegated, true)
        assert.ok($set.delegationApprovedAt instanceof Date)
        assert.deepEqual($unset, { delegationRequestedAt: 1 })
    } finally {
        Object.assign(cuitModel, { find, updateOne })
    }
})

test('reuses a recent ticket and renews an old one', async () => {
    setup({ ticket: storedTicket(20) })
    assert.equal((await getDelegatedTicket(minutesAgo(30))).token, 'saved')
    assert.equal(logins, 0)
    setup({ ticket: storedTicket(90) })
    assert.equal((await getDelegatedTicket(minutesAgo(120))).token, 'MASTER-TOKEN-1')
    assert.equal(savedTicket.token, 'MASTER-TOKEN-1')
})

test('does not use a ticket from before the approval', async () => {
    setup({ ticket: storedTicket(20) })
    assert.equal((await getDelegatedTicket(minutesAgo(5))).token, 'MASTER-TOKEN-1')
    setup({ ticket: storedTicket(20) })
    loginFails = true
    await assert.rejects(getDelegatedTicket(minutesAgo(5)), /No pudimos conectarnos con ARCA/)
})

test('keeps using a valid ticket if the renewal fails', async () => {
    setup({ ticket: storedTicket(90) })
    loginFails = true
    assert.equal((await getDelegatedTicket(minutesAgo(120))).token, 'saved')
    setup({ ticket: storedTicket(90, { expirationTime: new Date(Date.now() + MINUTE) }) })
    loginFails = true
    await assert.rejects(getDelegatedTicket(minutesAgo(120)), /No pudimos conectarnos con ARCA/)
})

test('simultaneous requests share one renewal, and a failure does not block the next one', async () => {
    setup()
    const tickets = await Promise.all([1, 2, 3].map(() => getDelegatedTicket(minutesAgo(30))))
    assert.deepEqual(tickets.map(({ token }) => token), Array(3).fill('MASTER-TOKEN-1'))
    setup()
    loginFails = true
    await assert.rejects(getDelegatedTicket(minutesAgo(30)))
    loginFails = false
    assert.equal((await getDelegatedTicket(minutesAgo(30))).token, 'MASTER-TOKEN-2')
})

test('accepts credentials with escaped line breaks', async () => {
    setup()
    process.env.ARCA_CERTIFICATE = process.env.ARCA_CERTIFICATE.replace(/\r?\n/g, '\\n')
    process.env.ARCA_PRIVATE_KEY = process.env.ARCA_PRIVATE_KEY.replace(/\r?\n/g, '\\n')
    assert.equal((await getDelegatedTicket(minutesAgo(30))).token, 'MASTER-TOKEN-1')
})

test('creating a CUIT: delegated without a certificate, and never approved by the client', async () => {
    setup()
    const created = []
    CuitService.count = async () => 0
    CuitService.create = async (data) => { created.push(data) }
    organizationModel.findById = async () => ({ maxCuits: 5 })
    const data = {
        cuit: '20-11111111-2', fullname: 'Ana', address: 'Calle 1', initAct: new Date(), registerType: 'MONOTRIBUTO', salePoint: '00003', staticVat: true,
    }
    const add = (body) => call(CuitController.addCuit, { body: { ...data, ...body } })

    assert.equal((await add({ delegated: false, delegationApprovedAt: new Date() })).statusCode, 200)
    assert.equal(created[0].delegated, true)
    assert.equal('delegationApprovedAt' in created[0], false)
    assert.equal(new cuitModel({ ...created[0] }).validateSync(), undefined)

    assert.equal((await add({ certificate: 'c', privateKey: 'k', delegated: true })).statusCode, 200)
    assert.equal(created[1].delegated, false)

    assert.equal(created[1].phone, undefined)
    assert.equal((await add({ phone: '+54 9 351 1234567' })).statusCode, 200)
    assert.equal(created.pop().phone, '3511234567')
    assert.equal((await add({ phone: '123' })).statusCode, 400)

    assert.equal((await add({ certificate: 'c' })).statusCode, 400)
    assert.equal((await add({ cuit: '20-1-2' })).statusCode, 400)
    delete process.env.ARCA_PRIVATE_KEY
    assert.equal((await add({})).statusCode, 503)
    assert.equal(created.length, 2)

    // Los CUIT que ya existen no tienen el campo `delegated`
    assert.ok(new cuitModel({ ...data, organization: 'org' }).validateSync().errors.certificate)
})
