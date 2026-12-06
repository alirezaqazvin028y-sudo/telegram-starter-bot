import { randomBytes } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { InlineKeyboard } from "grammy"

const DB_FILE = new URL("../films.json", import.meta.url)
const CHANNEL_ID = "@film_As1"
const CHANNEL_LINK = "https://t.me/film_As1"

const ADMIN_IDS = new Set(
  (process.env.ADMIN_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean),
)

let db = { films: {}, users: [], downloads: 0 }
let saveQueue = Promise.resolve()

async function loadDB() {
  try {
    const data = JSON.parse(await readFile(DB_FILE, "utf8"))
    db = {
      films: data.films && typeof data.films === "object" ? data.films : {},
      users: Array.isArray(data.users) ? data.users : [],
      downloads: Number(data.downloads) || 0,
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Database read error:", error)
    }
  }
}

const ready = loadDB()

function saveDB() {
  const snapshot = JSON.stringify(db, null, 2)
  saveQueue = saveQueue
    .catch(() => {})
    .then(() => writeFile(DB_FILE, snapshot, "utf8"))
  return saveQueue
}

function isAdmin(ctx) {
  return ADMIN_IDS.has(String(ctx.from?.id))
}

function adminOnly(ctx) {
  return isAdmin(ctx) && ctx.chat?.type === "private"
}

function rememberUser(ctx) {
  const id = ctx.from?.id
  if (id && !db.users.includes(id)) db.users.push(id)
}

async function checkMembership(ctx, userId) {
  const member = await ctx.api.getChatMember(CHANNEL_ID, userId)

  return (
    ["creator", "administrator", "member"].includes(member.status) ||
    (member.status === "restricted" && member.is_member)
  )
}

async function deliverFilm(ctx, film) {
  film.downloads = (Number(film.downloads) || 0) + 1
  db.downloads += 1

  try {
    await saveDB()
  } catch (error) {
    console.error("Statistics save error:", error)
  }

  if (film.type === "video") {
    return ctx.replyWithVideo(film.fileId, {
      caption: film.title,
    })
  }

  return ctx.replyWithDocument(film.fileId, {
    caption: film.title,
  })
}

async function askForMembership(ctx, code) {
  const keyboard = new InlineKeyboard()
    .url("عضویت در کانال", CHANNEL_LINK)
    .row()
    .text("عضو شدم، بررسی کن", `check_${code}`)

  return ctx.reply(
    "برای دریافت این فیلم، ابتدا باید عضو کانال ما شوی.\n\nبعد از عضویت، روی دکمه «عضو شدم، بررسی کن» بزن.",
    { reply_markup: keyboard },
  )
}

export function registerCommands(bot) {
  bot.command("start", async (ctx) => {
    await ready

    const code = (ctx.match || "").trim()

    if (!code) {
      rememberUser(ctx)
      await saveDB().catch(console.error)

      if (adminOnly(ctx)) {
        return ctx.reply(
          "سلام مدیر!\n\nبرای اضافه کردن فیلم، فایل ویدئو یا سند را ارسال یا فوروارد کن.\n\n/help برای دستورات",
        )
      }

      return ctx.reply("سلام! برای دریافت فیلم، لینک مخصوص آن را باز کن.")
    }

    const film = db.films[code]

    if (!film) {
      return ctx.reply("این لینک معتبر نیست یا فیلم حذف شده است.")
    }

    rememberUser(ctx)
    await saveDB().catch(console.error)

    try {
      const isMember = await checkMembership(ctx, ctx.from.id)

      if (!isMember) {
        return askForMembership(ctx, code)
      }

      return deliverFilm(ctx, film)
    } catch (error) {
      console.error("Membership check error:", error)
      return ctx.reply(
        "فعلاً امکان بررسی عضویت وجود ندارد. لطفاً کمی بعد دوباره تلاش کن.",
      )
    }
  })

  bot.callbackQuery(/^check_([a-f0-9]{16})$/, async (ctx) => {
    await ready

    const code = ctx.match[1]
    const film = db.films[code]

    if (!film) {
      return ctx.answerCallbackQuery({
        text: "این فیلم دیگر در دسترس نیست.",
        show_alert: true,
      })
    }

    try {
      const isMember = await checkMembership(ctx, ctx.from.id)

      if (!isMember) {
        return ctx.answerCallbackQuery({
          text: "هنوز عضویتت تأیید نشده. ابتدا عضو کانال شو.",
          show_alert: true,
        })
      }

      await ctx.answerCallbackQuery({
        text: "عضویت تأیید شد!",
      })

      rememberUser(ctx)
      return deliverFilm(ctx, film)
    } catch (error) {
      console.error("Membership callback error:", error)

      return ctx.answerCallbackQuery({
        text: "بررسی عضویت ناموفق بود. دوباره تلاش کن.",
        show_alert: true,
      })
    }
  })

  bot.command("help", async (ctx) => {
    if (!adminOnly(ctx)) {
      return ctx.reply("برای دریافت فیلم، لینک مخصوص آن را باز کن.")
    }

    return ctx.reply(
      "دستورات مدیریت:\n\n" +
        "ارسال یا فوروارد ویدئو: افزودن فیلم\n" +
        "/list - فهرست فیلم‌ها\n" +
        "/stats - آمار ربات\n" +
        "/delete CODE - حذف فیلم\n" +
        "/rename CODE عنوان جدید - تغییر نام\n" +
        "/id - شناسه تلگرام",
    )
  })

  bot.command("id", (ctx) =>
    ctx.reply(`شناسه شما: ${ctx.from?.id ?? "نامشخص"}`),
  )

  bot.command("list", async (ctx) => {
    await ready
    if (!adminOnly(ctx)) return

    const films = Object.entries(db.films)

    if (!films.length) return ctx.reply("هنوز فیلمی ثبت نشده است.")

    const lines = films.slice(0, 40).map(
      ([code, film]) =>
        `${film.title}\nکد: ${code}\nدریافت: ${film.downloads || 0}`,
    )

    return ctx.reply(lines.join("\n\n").slice(0, 3900))
  })

  bot.command("stats", async (ctx) => {
    await ready
    if (!adminOnly(ctx)) return

    return ctx.reply(
      `آمار ربات:\n\n` +
        `تعداد فیلم‌ها: ${Object.keys(db.films).length}\n` +
        `تعداد کاربران: ${db.users.length}\n` +
        `مجموع دریافت‌ها: ${db.downloads}`,
    )
  })

  bot.command("delete", async (ctx) => {
    await ready
    if (!adminOnly(ctx)) return

    const code = (ctx.match || "").trim()

    if (!code || !db.films[code]) {
      return ctx.reply("مثال:\n/delete abc123")
    }

    delete db.films[code]
    await saveDB()
    return ctx.reply("فیلم حذف شد.")
  })

  bot.command("rename", async (ctx) => {
    await ready
    if (!adminOnly(ctx)) return

    const match = (ctx.match || "").trim().match(/^(\S+)\s+([\s\S]+)$/)

    if (!match || !db.films[match[1]]) {
      return ctx.reply("مثال:\n/rename abc123 نام جدید فیلم")
    }

    db.films[match[1]].title = match[2].trim()
    await saveDB()
    return ctx.reply("نام فیلم تغییر کرد.")
  })

  async function handleMedia(ctx) {
    await ready
    if (!adminOnly(ctx)) return

    const video = ctx.message.video
    const document = ctx.message.document
    const media = video || document

    if (!media) return

    const code = randomBytes(8).toString("hex")
    const title =
      (ctx.message.caption || "").trim() ||
      media.file_name ||
      "فیلم بدون عنوان"

    db.films[code] = {
      title,
      fileId: media.file_id,
      type: video ? "video" : "document",
      downloads: 0,
    }

    try {
      await saveDB()

      const me = await ctx.api.getMe()
      const link = `https://t.me/${me.username}?start=${code}`

      return ctx.reply(
        `فیلم ثبت شد!\n\nعنوان: ${title}\n\nلینک دریافت:\n${link}`,
      )
    } catch (error) {
      console.error("Media save error:", error)
      return ctx.reply("ذخیره فیلم با خطا روبه‌رو شد.")
    }
  }

  bot.on("message:video", handleMedia)
  bot.on("message:document", handleMedia)
}
