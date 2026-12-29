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
    // DNI o CUIT, con los códigos de AFIP. Un consumidor final sin identificar no se guarda
    documentType: {
        type: String,
        required: true,
    },
    // Solo números
    document: {
        type: String,
        required: true,
    },
    vatCondition: {
        type: Number,
        required: true,
    },
    email: String,
})

customerSchema.index({ cuit: 1, document: 1 }, { unique: true })

const customerModel = mongoose.model('Customers', customerSchema)

export default customerModel
