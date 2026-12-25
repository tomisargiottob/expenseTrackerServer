import mongoose from 'mongoose'

// Ticket de ARCA del certificado de Facturama. Sirve para todos los CUIT que nos delegaron la facturación:
// nunca tiene que salir del servidor
const delegatedTicketSchema = new mongoose.Schema({
    // Ambiente y huella del certificado: al cambiar el certificado se pide otro ticket
    _id: {
        type: String,
    },
    token: {
        type: String,
        required: true,
    },
    sign: {
        type: String,
        required: true,
    },
    requestedAt: {
        type: Date,
        required: true,
    },
    expirationTime: {
        type: Date,
        required: true,
    },
})

const delegatedTicketModel = mongoose.model('DelegatedTickets', delegatedTicketSchema)

export default delegatedTicketModel
