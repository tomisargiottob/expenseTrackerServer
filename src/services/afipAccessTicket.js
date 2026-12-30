import forge from 'node-forge'
import xml2js from 'xml2js'
import { createClientAsync } from 'soap'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WSAA_WSDL = resolve(__dirname, 'wsaa.wsdl')
const MINUTE = 60 * 1000
const TICKET_DURATION = 12 * 60 * MINUTE
const REQUEST_TIMEOUT = MINUTE

const signRequest = (content, { certificate, privateKey }) => {
    const p7 = forge.pkcs7.createSignedData()
    p7.content = forge.util.createBuffer(content, 'utf8')
    p7.addCertificate(certificate)
    p7.addSigner({
        authenticatedAttributes: [
            { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
            { type: forge.pki.oids.messageDigest },
            { type: forge.pki.oids.signingTime, value: new Date() },
        ],
        certificate,
        digestAlgorithm: forge.pki.oids.sha256,
        key: privateKey,
    })
    p7.sign()
    return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary').toString('base64')
}

export const buildTicketRequest = (now = new Date()) => `<?xml version="1.0" encoding="UTF-8"?>
<loginTicketRequest version="1.0">
  <header>
    <uniqueId>${Math.floor(now.getTime() / 1000)}</uniqueId>
    <generationTime>${new Date(now.getTime() - 10 * MINUTE).toISOString()}</generationTime>
    <expirationTime>${new Date(now.getTime() + TICKET_DURATION).toISOString()}</expirationTime>
  </header>
  <service>wsfe</service>
</loginTicketRequest>`

export const parseTicketResponse = async (xml) => {
    const { loginTicketResponse } = await xml2js.parseStringPromise(xml, { explicitArray: false })
    return {
        token: loginTicketResponse.credentials.token,
        sign: loginTicketResponse.credentials.sign,
        expirationTime: new Date(loginTicketResponse.header.expirationTime),
    }
}

// Pide a AFIP un ticket de acceso para facturar. Vence cuando lo indica AFIP (12 horas).
export const requestAccessTicket = async ({ certificate, privateKey }) => {
    const endpoint = process.env.AFIP_ENVIRONMENT === 'testing'
        ? process.env.AFIP_LOGIN_ENDPOINT_TESTING
        : process.env.AFIP_LOGIN_ENDPOINT
    const client = await createClientAsync(WSAA_WSDL, { disableCache: true, endpoint })
    const [response] = await client.loginCmsAsync(
        { in0: signRequest(buildTicketRequest(), { certificate, privateKey }) },
        { timeout: REQUEST_TIMEOUT },
    )
    return parseTicketResponse(response.loginCmsReturn)
}
