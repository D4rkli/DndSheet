import asyncio
from pathlib import Path

from aiogram import Bot, Dispatcher, F
from aiogram.exceptions import TelegramBadRequest
from aiogram.types import FSInputFile, KeyboardButton, Message, ReplyKeyboardMarkup, WebAppInfo

from .config import settings

bot = Bot(token=settings.BOT_TOKEN)
dp = Dispatcher()
COVER = Path(__file__).with_name("welcome.jpg")
WELCOME = (
    "<b>Собери героя для следующей сессии</b>\n\n"
    "Выбери персонажа или создай нового. В листе можно записать заклинания, "
    "собрать снаряжение и следить за здоровьем, маной и энергией во время боя."
)


@dp.message(F.text == "/start")
async def start(message: Message):
    kb = ReplyKeyboardMarkup(
        keyboard=[[
            KeyboardButton(
                text="🎲 Открыть лист персонажа",
                web_app=WebAppInfo(url=settings.WEBAPP_URL),
            )
        ]],
        resize_keyboard=True,
    )

    if COVER.is_file():
        try:
            await message.answer_photo(
                photo=FSInputFile(COVER), caption=WELCOME, parse_mode="HTML", reply_markup=kb
            )
            return
        except TelegramBadRequest:
            # Keep the sheet accessible if Telegram rejects the image.
            pass
    await message.answer(WELCOME, parse_mode="HTML", reply_markup=kb)


async def main():
    await dp.start_polling(bot)


if __name__ == "__main__":
    asyncio.run(main())
