import webview
import os
import sys

# Получаем абсолютный путь к файлу index.html
current_dir = os.path.dirname(os.path.abspath(__file__))
html_path = os.path.join(current_dir, 'index.html')

# Создаем нативное окно
webview.create_window('Опорные точки - Прототип', url=f'file:///{html_path}', width=1200, height=800)
webview.start()
