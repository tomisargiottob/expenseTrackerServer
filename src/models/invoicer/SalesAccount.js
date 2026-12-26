import mongoose from 'mongoose'
import { MERCADOLIBRE, MERCADOPAGO, TIENDANUBE } from '../../constants/salesChannels'

// Cuenta de un canal de venta (una tienda de Tiendanube, un vendedor de Mercado Libre, una cuenta de Mercado Pago) conectada a un CUIT
const salesAccountSchema = new mongoose.Schema({
    channel: {
        type: String,
        required: true,
        enum: [TIENDANUBE, MERCADOLIBRE, MERCADOPAGO],
    },
    // Identificador de la cuenta en el canal
    accountId: {
        type: String,
        required: true,
    },
    name: {
        type: String,
        required: true,
    },
    cuit: {
        type: String,
        required: true,
        ref: 'Cuits'
    },
    organization: {
        type: String,
        required: true,
        ref: 'Organization'
    },
    accessToken: {
        type: String,
        required: true,
        select: false,
    },
    // Solo Mercado Pago: muestra también las transferencias recibidas, que pueden no ser ventas
    includeTransfers: {
        type: Boolean,
        default: false,
    },
    // Los tres que siguen no se usan con Tiendanube: en los otros canales el token vence y hay que renovarlo
    refreshToken: {
        type: String,
        select: false,
    },
    expiresAt: {
        type: Date,
    },
    refreshLockedUntil: {
        type: Date,
    },
}, {timestamps: true})

// Una cuenta pertenece a un solo CUIT, para que una venta no se facture dos veces
salesAccountSchema.index({channel: 1, accountId: 1}, {unique: true})

const salesAccountModel = mongoose.model('SalesAccounts', salesAccountSchema)

export default salesAccountModel
