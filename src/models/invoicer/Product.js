import mongoose from 'mongoose'

// "Remera" y "REMERÁ" son el mismo producto. Las consultas por nombre la tienen que indicar para usar el índice
export const NAME_COLLATION = { locale: 'es', strength: 1 }

const productSchema = new mongoose.Schema({
    cuit: {
        type: String,
        required: true,
        ref: 'Cuits',
    },
    name: {
        type: String,
        required: true,
    },
    // Con IVA incluido, igual que en los ítems de la factura
    unitValue: {
        type: Number,
        required: true,
    },
    // Un porcentaje, "Exento" o "No gravado"
    iva: {
        type: String,
        required: true,
    },
})

productSchema.index({ cuit: 1, name: 1 }, { unique: true, collation: NAME_COLLATION })

const productModel = mongoose.model('Products', productSchema)

export default productModel
