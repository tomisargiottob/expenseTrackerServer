import mongoose from 'mongoose'

const customerSchema = new mongoose.Schema({
    cuit: {
        type: String,
        required: true,
        ref: 'Cuits',
    },
    name: {
        type: String,
        required: true,
    },
    // DNI, CUIT o, si es un consumidor final sin documento, sin identificar. Con los códigos de AFIP
    documentType: {
        type: String,
        required: true,
    },
    // Solo números. Vacío si no tiene
    document: {
        type: String,
        default: '',
    },
    vatCondition: {
        type: Number,
        required: true,
    },
    email: String,
})

// Puede haber varios clientes sin documento
customerSchema.index({ cuit: 1, document: 1 }, { unique: true, partialFilterExpression: { document: { $gt: '' } } })

const customerModel = mongoose.model('Customers', customerSchema)

export default customerModel
