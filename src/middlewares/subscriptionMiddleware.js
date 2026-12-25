import PaymentService from '../services/paymentService/paymentService'

const paymentService = new PaymentService()

// Va después de getUser, en las rutas que emiten comprobantes. El frontend lleva al perfil cuando recibe un 402
const requireSubscription = async (req, res, next) => {
    try {
        if(!await paymentService.isActive(res.locals.user.organization)) {
            return res.status(402).json({message: 'Activá tu suscripción desde el perfil para seguir facturando'})
        }
        next()
    } catch (err) {
        console.error(err.message)
        return res.status(500).json({message: 'No se pudo comprobar tu suscripción. Volvé a intentarlo.'})
    }
}

export default requireSubscription
