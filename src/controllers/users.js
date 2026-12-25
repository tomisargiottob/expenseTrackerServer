import User from '../models/User';
import Organization from '../models/Organization';
import bcrypt from 'bcryptjs';
import Util from '../utils/auth';
import PaymentService from '../services/paymentService/paymentService';

const util = new Util()
const paymentService = new PaymentService()

const isFilled = (value) => typeof value === 'string' && value.trim().length > 0

// El hash de la contraseña nunca se envía al navegador.
const toPublicUser = (user) => {
    const { password, ...publicUser } = user.toJSON()
    return { ...publicUser, id: user._id }
}

// Las mismas reglas se validan en el frontend (layouts/Register).
const getRegistrationError = ({ name, organization, email, password }) => {
    if (!isFilled(name) || name.trim().length < 4) return 'El nombre debe tener al menos 4 caracteres'
    if (!isFilled(organization)) return 'Ingresá el nombre de tu organización'
    if (!isFilled(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'El correo electrónico no es válido'
    const passwordRules = [/.{8,}/, /[A-Z]/, /[a-z]/, /\d/, /[^A-Za-z0-9\s]/]
    if (typeof password !== 'string' || !passwordRules.every((rule) => rule.test(password))) {
        return 'La contraseña no cumple los requisitos'
    }
    return null
}
class UserController {
    static async loginUser (req, res) {
        try {
          const { email, password } = req.body
          if (!isFilled(email) || !isFilled(password)) {
            return res.status(400).json({ message: 'Ingresá tu correo y contraseña' });
          }

          const user = await User.findOne({
            email: email.trim().toLowerCase(),
          });

          if (!user || !bcrypt.compareSync(password, user.password)) {
            return res.status(401).json({ message: 'Correo o contraseña incorrectos' });
          }

          const organizationStatus = await paymentService.getSuscriptionData(user.organization)
          res.send({user: toPublicUser(user), token: util.generateJwtToken({ id: user._id }), ...organizationStatus});
        } catch (error) {
          console.log(error.message)
          res.status(500).json({ message: 'No se pudo iniciar sesión' });
        }
      }

    static async registerUser (req, res) {
        try {
            const validationError = getRegistrationError(req.body)
            if (validationError) return res.status(400).json({ message: validationError })

            const { organization, name, password } = req.body
            const email = req.body.email.trim().toLowerCase()
            const existentUser = await User.findOne({email})
            if (existentUser) return res.status(409).json({ message: 'Ya existe una cuenta con ese correo' })

            const newOrg = new Organization({name: organization.trim(), maxCuits: 5, freeAccount: false});
            await newOrg.save();
            const user = new User({name: name.trim(), email, role: 'admin', organization: newOrg._id});
            user.password = bcrypt.hashSync(password, bcrypt.genSaltSync(10));
            await user.save();
            res.send('Usuario registrado correctamente');
        } catch (error) {
            console.log(error.message)
            res.status(500).json({ message: 'No se pudo crear la cuenta' });
        }
    }
    static async getUserData(req, res) {
      try {
        let tokenData = await util.decodeJwt(req.header('Authorization'))
        const user = await User.findOne({_id: tokenData.user.id})
        if(!user) {
          return res.status(401).json({message: 'El usuario no existe'})
        }
        const organizationStatus = await paymentService.getSuscriptionData(user.organization)
        res.send({user: toPublicUser(user), token: util.generateJwtToken({ id: user._id }), ...organizationStatus});
      } catch (err) {
        // El frontend solo cierra la sesión con un 401
        if(err === 'JWT_ERROR') {
          return res.status(401).json({message: 'Sesión inválida'})
        }
        console.error(err.message)
        res.status(500).json({message: 'No se pudieron cargar tus datos'})
      }
    }
}

export default UserController