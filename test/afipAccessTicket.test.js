import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import forge from 'node-forge'
import { buildTicketRequest, parseTicketResponse, requestAccessTicket } from '../src/services/afipAccessTicket'

const ticketXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<loginTicketResponse version="1.0"><header><source>wsaa</source><expirationTime>2026-12-25T00:00:00.000-03:00</expirationTime></header>
<credentials><token>TOKEN</token><sign>SIGN</sign></credentials></loginTicketResponse>`

const createCredentials = () => {
    const keys = forge.pki.rsa.generateKeyPair(1024)
    const certificate = forge.pki.createCertificate()
    certificate.publicKey = keys.publicKey
    certificate.serialNumber = '01'
    certificate.validity.notAfter.setFullYear(certificate.validity.notBefore.getFullYear() + 1)
    certificate.setSubject([{ name: 'commonName', value: 'test' }])
    certificate.setIssuer([{ name: 'commonName', value: 'test' }])
    certificate.sign(keys.privateKey, forge.md.sha256.create())
    return { certificate: forge.pki.certificateToPem(certificate), privateKey: forge.pki.privateKeyToPem(keys.privateKey) }
}

test('asks for a 12 hour ticket', () => {
    const request = buildTicketRequest(new Date('2026-12-24T12:00:00Z'))
    assert.match(request, /<generationTime>2026-12-24T11:50:00.000Z</)
    assert.match(request, /<expirationTime>2026-12-25T00:00:00.000Z</)
})

test('uses the expiration that AFIP returns', async () => {
    const ticket = await parseTicketResponse(ticketXml)
    assert.deepEqual(ticket, { token: 'TOKEN', sign: 'SIGN', expirationTime: new Date('2026-12-25T03:00:00Z') })
})

test('sends the signed request and reads the ticket', async () => {
    let body = ''
    const escaped = ticketXml.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    const server = http.createServer((req, res) => {
        req.on('data', (chunk) => { body += chunk })
        req.on('end', () => {
            res.setHeader('Content-Type', 'text/xml')
            res.setHeader('Connection', 'close')
            res.end(`<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov"><loginCmsReturn>${escaped}</loginCmsReturn></loginCmsResponse></soapenv:Body></soapenv:Envelope>`)
        })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    server.unref()
    process.env.AFIP_ENVIRONMENT = 'testing'
    process.env.AFIP_LOGIN_ENDPOINT_TESTING = `http://127.0.0.1:${server.address().port}/`

    const ticket = await requestAccessTicket(createCredentials())
    assert.equal(ticket.token, 'TOKEN')
    const cms = body.match(/in0>([^<]+)</)[1]
    const message = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.decode64(cms)))
    assert.match(forge.asn1.toDer(message.rawCapture.content).getBytes(), /<service>wsfe<\/service>/)
})
