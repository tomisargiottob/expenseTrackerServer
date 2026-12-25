import axios from 'axios'
import { sleep } from '../../utils/concurrency'

const MAX_ATTEMPTS = 4
const MAX_DELAY = 5000
const REQUEST_TIMEOUT = 15000

// Un problema con el canal de venta. El mensaje se le muestra al usuario
export class ChannelError extends Error {
    constructor(message, status, code) {
        super(message)
        this.status = status
        this.code = code
    }
}

// El error de axios lleva el token en los headers: se reemplaza para que nunca llegue a un log
export const createRequest = ({ getErrorMessage, getHeaders = () => ({}), getRetryDelay }) => {
    const request = async (config, attempt = 1) => {
        try {
            return await axios({
                timeout: REQUEST_TIMEOUT,
                ...config,
                headers: { ...getHeaders(), ...config.headers },
            })
        } catch (err) {
            const status = err.response?.status
            if (status === 429 && attempt < MAX_ATTEMPTS) {
                await sleep(Math.min(getRetryDelay(err.response, attempt), MAX_DELAY))
                return request(config, attempt + 1)
            }
            throw new ChannelError(getErrorMessage(status), status, err.response?.data?.error)
        }
    }
    return request
}
