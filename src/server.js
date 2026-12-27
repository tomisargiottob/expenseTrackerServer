import express from 'express'
import './dbConnect'
const app = express()
// rawBody: el cuerpo sin procesar, para verificar la firma de los webhooks
app.use(express.json({ verify: (req, res, body) => { req.rawBody = body } }))
import userRouter from './routes/usersRoute'
import organizationsRouter from './routes/organizationRoute'
import tiendanubeWebhooksRouter from './routes/tiendanubeWebhooksRoute'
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
app.listen(port, () => console.log(`Node JS Server started at port ${port}!`))