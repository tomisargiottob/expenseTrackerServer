import mongoose from 'mongoose'

// Lo que el usuario agrega a sus comprobantes. Ver services/invoiceDesign.js
const invoiceDesignSchema = new mongoose.Schema({
    logo: String, // data:image/jpeg;base64,...
    tradeName: String,
    phone: String,
    email: String,
    website: String,
    grossIncome: String,
    footerNote: String,
}, { _id: false })

const cuitSchema = new mongoose.Schema({ 
    fullname : {
        type : String,
        required : true
    },
    cuit:{
        type : String,
        required : true
    },
    registerType : {
        type : String,
        required : true
    },
    // Solo para monotributistas, y opcional. Ver monotributoCategories en constants/AFIP.js
    monotributoCategory: String,
    // Porcentajes del tope de la categoría en los que se avisa. Sin ninguno, no se avisa. Ver services/monotributoAlertService.js
    monotributoAlerts: {
        type: [Number],
        default: [80, 100],
    },
    // El mayor de esos porcentajes que ya se avisó
    monotributoAlerted: Number,
    // WhatsApp del cliente, para escribirle desde la visión global. Opcional. Ver utils/phone.js
    phone: String,
    salePoint: {
        type: String,
        required: true,       
    },
    balance: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Balances'      
    },
    address: {
        type: String,
        required: true,       
    },
    initAct: {
        type: Date,
        required: true,       
    },
    organization: {
        type: String,
        required: true,
        ref: 'Organization'
    },
    staticVat: {
        type: Boolean,
        required: true,
    },
    vat: {
        type: Number,
        required: false,
        default: 21
    },
    // Nos delegó la facturación en ARCA: se factura con el certificado de Facturama y no con uno propio
    delegated: {
        type: Boolean,
        default: false,
    },
    // Cuándo confirmamos que la cuenta es del dueño del CUIT y aceptamos la delegación. Sin esto no se puede facturar:
    // cualquiera podría agregar un CUIT ajeno que ya nos delegó la facturación. Ver scripts/approveDelegation.js
    delegationApprovedAt: {
        type: Date,
    },
    // Tiene certificado propio y pidió pasarse a la delegación. Lo sigue usando hasta que la aprobemos
    delegationRequestedAt: {
        type: Date,
    },
    certificate: {
        type: String,
        required() { return !this.delegated },
    },
    privateKey: {
        type: String,
        required() { return !this.delegated },
    },
    // Hay que pedirlo aparte: con el logo pesa demasiado para el resto de las consultas
    invoiceDesign: {
        type: invoiceDesignSchema,
        select: false,
    },
})

const cuitModel = mongoose.model('Cuits' , cuitSchema)

export default cuitModel