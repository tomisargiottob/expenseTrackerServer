import express from 'express'
import './dbConnect'
const app = express()
// Una planilla de 1000 facturas ocupa cerca de medio MB
const BODY_LIMIT = '1mb'
// rawBody: el cuerpo sin procesar, para verificar la firma de los webhooks
app.use(express.json({ limit: BODY_LIMIT, verify: (req, res, body) => { req.rawBody = body } }))
import userRouter from './routes/usersRoute'
import organizationsRouter from './routes/organizationRoute'
import tiendanubeWebhooksRouter from './routes/tiendanubeWebhooksRoute'
import invoiceBatchWorker from './services/invoiceBatchWorker'
import recurringInvoiceScheduler from './services/recurringInvoiceScheduler'
import cors from 'cors';

app.use(cors())
app.use('/api/users/' , userRouter)
// Sin "tiendanube" en la ruta: su portal de socios rechaza las URL que tienen esa palabra
app.use('/api/webhooks' , tiendanubeWebhooksRouter)
app.use('/api' , organizationsRouter)
app.get('/',(req,res) => {
  try {
    res.status(200).json({ message: 'Bienvenido al api de Facturama'})
  } catch (err) {
    res.status(500).json({ message: 'El servidor no responde'})
  }
})

const port = process.env.PORT || 5000
app.listen(port, () => {
  console.log(`Node JS Server started at port ${port}!`)
  invoiceBatchWorker.start()
  recurringInvoiceScheduler.start()
})

// En cada deploy PM2 cierra este proceso. La factura en curso se termina, y las demás las retoma el proceso nuevo
let closing = false
const close = async () => {
  if (closing) return
  closing = true
  try {
    // Antes que las cargas: mientras tanto podría crear otra
    await recurringInvoiceScheduler.close()
    await invoiceBatchWorker.close()
  } catch (err) {
    console.error(err.message)
  }
  process.exit(0)
}
process.on('SIGINT', close)
process.on('SIGTERM', close)
