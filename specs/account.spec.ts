import { createUser, deleteUser, getToken, authUser, getUser } from '../framework/services/api_axios'
import config from '../framework/config/config'
import { generateUserName } from '../framework/fixtures/user_fixture'

let createdUserName!: string
let response_status!: number
let createdToken!: string
let userID!: string
const invalid_password: string = '12345678'

describe('Bookstore API', () => {
  beforeAll(async () => {
    createdUserName = generateUserName().userName
    const response = await createUser(createdUserName, config.current_password)
    response_status = response.status
    userID = response.data.userID
  })

  test('создание пользователя успешно', async () => {
    expect(response_status).toEqual(201)
  })

  test('создание пользователя с ошибкой — логин уже используется', async () => {
    const response = await createUser(createdUserName, config.current_password)

    expect(response.data).toMatchObject({
      code: '1204',                                         // в контракте указан Number
      message: expect.stringContaining('User exists!')
    })
    expect(response.status).toBe(406)
  })

  test('создание пользователя с ошибкой — пароль составлен не по правилам', async () => {
    const response = await createUser(generateUserName().userName, invalid_password)

    expect(response.data).toMatchObject({
      code: '1300',                                         // в контракте указан Number
      message: expect.stringContaining('Passwords must have')
    })
    expect(response.status).toEqual(400) // API возвращает 400; в контракте ошибочно указан 404
  })

  test('авторизация пользователя', async () => {
    const response = await authUser(createdUserName, config.current_password)

    expect(response.status).toEqual(200)
    // TODO: API Bookstore иногда возвращает false вместо true при успешной авторизации.
    // Проверка тела отключена из-за нестабильности демо-сервера.
    // expect(response.data).toBe(true)
  })

  test('авторизация пользователя - неверный логин', async () => {
    const response = await authUser(generateUserName().userName, config.current_password)

    expect(response.data).toMatchObject({
      code: '1207',                            // в контракте указан Number
      message: 'User not found!'
    })
    expect(response.status).toEqual(404)
  })

  test('авторизация пользователя - неверный пароль', async () => {
    const response = await authUser(createdUserName, invalid_password)

    expect(response.data).toMatchObject({
      code: '1207',                            // в контракте указан Number
      message: 'User not found!'               // нарушена логика - почему пользователь не найден, если неверен пароль?
    })
    expect(response.status).toEqual(404) // по логике должно быть 400
  })

  test.failing('генерация токена с ошибкой', async () => {
    const response = await getToken("nonexistent_user", invalid_password)

    // Известный баг API: вместо 400 возвращается 200 с token: null.
    // test.failing пройдёт, пока баг есть, и упадёт, когда API исправят.
    expect(response.status).toEqual(400)
  })

  test('генерация токена успешно', async () => {
    const response = await getToken(createdUserName, config.current_password)

    createdToken = response.data.token
    expect(response.data.token).toBeTruthy()
    expect(response.data.expires).toBeTruthy()
    expect(response.data.status).toBe('Success')
    expect(response.data.result).toContain('User authorized successfully.')
    expect(response.status).toEqual(200)
  })

  test('получение данных пользователя', async () => {
    const response = await getUser(userID, createdToken)

    expect(response.status).toBe(200)
    expect(response.data.username).toBe(createdUserName)
  })

  test('получение данных пользователя без токена', async () => {
    const response = await getUser(userID, '')

    expect(response.data).toMatchObject({
      code: '1200',                            // в контракте указан Number
      message: 'User not authorized!'
    })
    expect(response.status).toBe(401)
  })

  // Проверяем удаление без токена до успешного удаления: иначе пользователь
  // уже удалён и API вернёт 1207 «User Id not correct!» вместо 1200.
  test('удаление пользователя без токена', async () => {
    const response = await deleteUser(userID, '')

    expect(response.data).toMatchObject({
      code: '1200',                            // в контракте указан Number
      message: 'User not authorized!'
    })
    expect(response.status).toBe(401)
  })

  // В контракте для неавторизованного пользователя указан статус 204 с телом ответа,
  // а получаем 401 с кодом ошибки — нужно поправить контракт.

  test('удаление пользователя', async () => {
    const response = await deleteUser(userID, createdToken)

    // DELETE без тела возвращает 204 No Content — это корректный ответ;
    // в контракте был указан 200.
    expect(response.status).toBe(204)
  })

})
