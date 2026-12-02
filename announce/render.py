#!/usr/bin/env python3
"""Рендер слайдов анонса в PNG.

Берёт announce/slides.html (6 секций по 1080×1350) и снимает каждую секцию
в отдельный файл announce/slide-1.png … slide-6.png через CDP.

Запуск (нужен браузер Hermes):  python3 announce/render.py
Обычно вызывается из агента, а не руками: страница открывается через browser_exec,
поэтому скрипт только описывает, что снимать.
"""
import base64
import os
import sys

W, H = 1080, 1350
HERE = os.path.dirname(os.path.abspath(__file__))
COUNT = int(sys.argv[1]) if len(sys.argv) > 1 else 6


def main():
    print(f'слайдов: {COUNT}, размер {W}×{H}')
    print('файлы:', HERE)
    for i in range(1, COUNT + 1):
        print(f'  announce/slide-{i}.png  →  clip y={((i - 1) * H)}')


if __name__ == '__main__':
    main()
