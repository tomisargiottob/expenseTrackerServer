// Una sola dirección: sin comas, punto y coma ni <>, que agregarían otros destinatarios
const EMAIL = /^[^\s@,;:<>()"[\]\\]+@[^\s@,;:<>()"[\]\\]+\.[^\s@,;:<>()"[\]\\]+$/
const MAX_LENGTH = 254

export const isValidEmail = (value) => typeof value === 'string' && value.length <= MAX_LENGTH && EMAIL.test(value)
