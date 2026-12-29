import mongoose from 'mongoose'

const BalanceSchema = new mongoose.Schema({ 
    date : {
        type : Date,
        required : true
    },
    amount:{
        type : Number,
        required : true
    },
    cuit: {
        type: String,
        required: true,          
        ref: 'Cuits' 
    },
})

// Lo facturado por un CUIT en los últimos 12 meses
BalanceSchema.index({cuit: 1, date: 1})

const balanceModel = mongoose.model('Balances' , BalanceSchema)

export default balanceModel