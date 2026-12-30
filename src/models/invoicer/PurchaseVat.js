import mongoose from 'mongoose'

// El total de IVA de las compras de un CUIT en un mes. Los comprobantes no se guardan
const purchaseVatSchema = new mongoose.Schema({
    cuit: {
        type: String,
        required: true,
        ref: 'Cuits',
    },
    // yyyy-MM
    period: {
        type: String,
        required: true,
    },
    amount: {
        type: Number,
        required: true,
    },
    // ARCA, si salió del archivo de Mis Comprobantes, o MANUAL. Ver services/purchaseVatService.js
    source: {
        type: String,
        required: true,
    },
    // Cuándo se cargó. Antes de que termine el mes, las compras están incompletas
    updatedAt: {
        type: Date,
        required: true,
    },
})

purchaseVatSchema.index({ cuit: 1, period: 1 }, { unique: true })

const purchaseVatModel = mongoose.model('PurchaseVats', purchaseVatSchema)

export default purchaseVatModel
