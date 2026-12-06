const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('path')

let cvClient = null
function getCvClient () {
  if (!cvClient) {
    const { CvCoreClient } = require('./cvcore-client')
    cvClient = new CvCoreClient()
  }
  return cvClient
}

ipcMain.handle('cvcore:call', async (event, payload) => {
  try {
    return await getCvClient().request(payload)
  } catch (e) {
    return { status: 'error', code: 'CVCORE_UNAVAILABLE', message: e.message }
  }
})

function createWindow () {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  })

  // Отключаем меню по умолчанию для более чистого вида приложения
  win.setMenuBarVisibility(false)

  // Загружаем HTML файл прототипа
  win.loadFile('index.html')
}

app.whenReady().then(() => {
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (cvClient) { cvClient.close(); cvClient = null }
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
