import errors from 'common-errors'
import PaymentService from "../services/paymentService/paymentService"

// Los errores de Mercado Pago llegan en inglés: al usuario solo se le muestran los nuestros
const sendError = (res, err, fallbackMessage) => {
    if (err instanceof errors.ValidationError) {
        return res.status(400).json({message: err.message})
    }
    console.error(err.message)
    return res.status(500).json({message: fallbackMessage})
}

class PaymentController {
    constructor() {
        this.paymentService = new PaymentService()
    }
    async createPayment(req, res) {
        try {
            const { cuitAmount, payerEmail } = req.body;
            const { response } = await this.paymentService.createSubscription(cuitAmount, res.locals.user, payerEmail)
            res.status(200).json({message: 'Suscripción creada', paymentId: response.id, link: response.init_point})
        } catch (err) {
            sendError(res, err, 'No se pudo actualizar la suscripción. Volvé a intentarlo.')
        }
    }
    async pauseSuscription(req, res) {
        try {
            await this.paymentService.pauseSuscription(res.locals.user)
            res.status(204).end()
        } catch (err) {
            sendError(res, err, 'No se pudo detener la suscripción. Volvé a intentarlo o escribinos por WhatsApp.')
        }
    }
}

export default PaymentController
