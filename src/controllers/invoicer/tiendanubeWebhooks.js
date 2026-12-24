import { createHmac, timingSafeEqual } from 'crypto'
import TiendanubeService from '../../services/tiendanube/tiendanubeService'

// Tiendanube firma el cuerpo tal como lo envía, por eso server.js guarda req.rawBody
export const verifySignature = (req, res, next) => {
    const secret = process.env.TIENDANUBE_APP_SECRET
    const received = Buffer.from(req.header('x-linkedstore-hmac-sha256') || '')
    const expected = Buffer.from(secret && req.rawBody ? createHmac('sha256', secret).update(req.rawBody).digest('hex') : '')
    if (!expected.length || received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return res.status(401).json({ message: 'Firma inválida' })
    }
    next()
}

class TiendanubeWebhookController {
    // Sirve para app/uninstalled y store/redact. Las facturas se conservan
    static async removeStore(req, res) {
        try {
            await TiendanubeService.removeUninstalledStore(req.body.store_id)
            res.status(200).json({})
        } catch (err) {
            // Con un error, Tiendanube vuelve a enviar el aviso
            console.error(`No se pudo quitar la tienda ${req.body.store_id}: ${err.message}`)
            res.status(500).json({})
        }
    }

    // No se guardan datos del comprador fuera de las facturas, que son comprobantes fiscales y hay que conservarlas
    static redactCustomer(req, res) {
        res.status(200).json({})
    }

    static async sendCustomerData(req, res) {
        // Responde antes de enviar el correo: Tiendanube espera 3 segundos como máximo
        res.status(200).json({})
        try {
            await TiendanubeService.sendCustomerData(req.body)
        } catch (err) {
            console.error(`No se pudo enviar el pedido de datos ${req.body.data_request?.id} de la tienda ${req.body.store_id}: ${err.message}`)
        }
    }
}

export default TiendanubeWebhookController
