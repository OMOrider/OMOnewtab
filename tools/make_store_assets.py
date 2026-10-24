# -*- coding: utf-8 -*-
"""生成 Edge 加载项商店需要的视觉素材：
   docs/store/logo-300.png          扩展 logo（300×300）
   docs/store/tile-440x280.png      小促销图块
   docs/store/tile-1400x560.png     大促销图块
   截图（1280×800）请用真实界面截取，见 docs/PUBLISHING.md

用法： python tools/make_store_assets.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
OUT = os.path.join(ROOT, "docs", "store")
ICON = os.path.join(ROOT, "icons", "icon128.png")

BG = (24, 95, 165)        # #185FA5
BG2 = (12, 52, 94)        # 渐变的深色端
FG = (255, 255, 255)
SUB = (206, 222, 240)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
]


def load_font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def gradient(size, top, bottom):
    w, h = size
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        color = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        d.line([(0, y), (w, y)], fill=color)
    return img


def fit_font(text, max_width, start, minimum=10):
    """从 start 号开始缩小，直到文字宽度能塞进 max_width。"""
    size = start
    while size > minimum:
        f = load_font(size)
        if f.getlength(text) <= max_width:
            return f
        size -= 1
    return load_font(minimum)


def icon_card(size):
    """白色圆角卡片 + 插件图标，蓝色背景上才看得清。"""
    card = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=(255, 255, 255, 255))
    inner = int(size * 0.72)
    side = (size - inner) // 2
    icon = Image.open(ICON).convert("RGBA").resize((inner, inner), Image.LANCZOS)
    card.alpha_composite(icon, (side, side))
    return card


def make_logo():
    img = gradient((300, 300), BG, BG2).convert("RGBA")
    card = icon_card(210)
    img.alpha_composite(card, ((300 - 210) // 2, (300 - 210) // 2))
    img.convert("RGB").save(os.path.join(OUT, "logo-300.png"))
    print("logo-300.png")


def make_tile(size):
    w, h = size
    img = gradient((w, h), BG, BG2).convert("RGBA")
    d = ImageDraw.Draw(img)

    card_size = int(h * 0.46)
    pad = int(h * 0.14)
    card = icon_card(card_size)
    img.alpha_composite(card, (pad, (h - card_size) // 2))

    tx = pad + card_size + int(h * 0.10)
    max_text = w - tx - int(h * 0.10)

    title = "OMOnewtab"
    title_font = fit_font(title, max_text, int(h * 0.22))
    title_y = int(h * 0.20)
    d.text((tx, title_y), title, font=title_font, fill=FG)

    lines = ["双页新标签页", "搜索 · 时钟 · 收藏夹可视化管理"]
    sub_font = fit_font(max(lines, key=len), max_text, int(h * 0.10))
    y = title_y + int(title_font.size * 1.30)
    for line in lines:
        d.text((tx, y), line, font=sub_font, fill=SUB)
        y += int(h * 0.13)

    name = f"tile-{w}x{h}.png"
    img.convert("RGB").save(os.path.join(OUT, name))
    print(name)


def main():
    os.makedirs(OUT, exist_ok=True)
    if not os.path.exists(ICON):
        raise SystemExit(f"缺少 {ICON}，先运行 tools/gen_icons.py")
    make_logo()
    make_tile((440, 280))
    make_tile((1400, 560))


if __name__ == "__main__":
    main()
