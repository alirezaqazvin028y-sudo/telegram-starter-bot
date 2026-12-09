
import { Bot, InlineKeyboard, webhookCallback } from "grammy";
import { createClient } from "@supabase/supabase-js";

const CHANNEL = "@film_As1";
const CHANNEL_LINK = "https://t.me/film_As1";

function createCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes)
    .map(x => x.toString(16).padStart(2, "0"))
    .join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("Film_As1 bot is running!");
    }

    if (request.method !== "POST" || url.pathname !== "/telegram") {
      return new Response("Not found", { status: 404 });
    }

    if (
      !env.TELEGRAM_BOT_TOKEN ||
      !env.SUPABASE_URL ||
      !env.SUPABASE_SERVICE_ROLE_KEY ||
      !env.WEBHOOK_SECRET
    ) {
      return new Response("Missing configuration", { status: 500 });
    }

    const supabase = createClient(
      env.SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      }
    );

    const bot = new Bot(env.TELEGRAM_BOT_TOKEN);

    const admins = String(env.ADMIN_IDS || "")
      .split(",")
      .map(x => x.trim())
      .filter(x => /^\d+$/.test(x));

    const isAdmin = ctx =>
      admins.includes(String(ctx.from?.id)) &&
      ctx.chat?.type === "private";

    async function getFilm(code) {
      const { data, error } = await supabase
        .from("films")
        .select("*")
        .eq("code", code)
        .maybeSingle();

      if (error) throw error;
      return data;
    }

    async function rememberUser(ctx) {
      const { error } = await supabase
        .from("users")
        .upsert(
          { telegram_id: String(ctx.from.id) },
          { onConflict: "telegram_id" }
        );

      if (error) throw error;
    }

    async function checkMembership(ctx) {
      const member = await ctx.api.getChatMember(
        CHANNEL,
        ctx.from.id
      );

      return (
        ["creator", "administrator", "member"].includes(member.status) ||
        (member.status === "restricted" && member.is_member)
      );
    }

    async function sendFilm(ctx, film) {
      const { error } = await supabase
        .from("films")
        .update({
          downloads: (Number(film.downloads) || 0) + 1
        })
        .eq("code", film.code);

      if (error) console.error("Download count error:", error);

      if (film.type === "video") {
        return ctx.replyWithVideo(film.file_id, {
          caption: film.title
        });
      }

      return ctx.replyWithDocument(film.file_id, {
        caption: film.title
      });
    }

    function membershipKeyboard(code) {
      return new InlineKeyboard()
        .url("عضویت در کانال", CHANNEL_LINK)
        .row()
        .text("عضو شدم، بررسی کن", `check_${code}`);
    }

    bot.catch(err => {
      console.error("Bot error:", err.error || err);
    });

    // درخواست فیلم توسط کاربران
    bot.command("request", async ctx => {
      if (ctx.chat.type !== "private") return;

      const title = String(ctx.match || "").trim();

      if (!title) {
        return ctx.reply(
          "برای درخواست فیلم، نام فیلم را بعد از دستور بنویس:\n\n" +
          "/request نام فیلم"
        );
      }

      if (title.length > 300) {
        return ctx.reply("نام درخواست خیلی طولانی است.");
      }

      const username = ctx.from.username
        ? `@${ctx.from.username}`
        : "ندارد";

      const message =
        "🎬 درخواست فیلم جدید\n\n" +
        `🎞 نام فیلم: ${title}\n` +
        `👤 نام کاربر: ${ctx.from.first_name || "نامشخص"}\n` +
        `🔹 آیدی کاربر: ${ctx.from.id}\n` +
        `🔹 یوزرنیم: ${username}`;

      let sent = false;

      if (admins.length === 0) {
        console.error("Request error: ADMIN_IDS is empty or invalid");
      }

      for (const adminId of admins) {
        try {
          await ctx.api.sendMessage(Number(adminId), message);
          sent = true;
        } catch (e) {
          console.error(
            "Request notification error for admin:",
            adminId,
            e?.description || e?.message || String(e)
          );
        }
      }

      if (sent) {
        return ctx.reply(
          "✅ درخواست فیلمت برای مدیران ارسال شد.\n\n" +
          "ممنون از پیشنهادت ❤️"
        );
      }

      return ctx.reply(
        "ارسال درخواست ناموفق بود. لطفاً بعداً دوباره امتحان کن."
      );
    });

    bot.command("start", async ctx => {
      const code = String(ctx.match || "").trim();

      if (!code) {
        try {
          await rememberUser(ctx);
        } catch (e) {
          console.error("User save error:", e);
        }

        if (isAdmin(ctx)) {
          return ctx.reply(
            "سلام مدیر!\n\n" +
            "برای افزودن فیلم، ویدئو یا سند را ارسال کن.\n\n" +
            "/help برای راهنما"
          );
        }

        return ctx.reply(
          "سلام! به ربات فیلم خوش آمدی 🎬\n\n" +
          "برای دریافت فیلم، لینک مخصوص آن را باز کن.\n\n" +
          "برای درخواست فیلم دلخواهت بنویس:\n" +
          "/request نام فیلم"
        );
      }

      try {
        const film = await getFilm(code);

        if (!film) {
          return ctx.reply(
            "این لینک معتبر نیست یا فیلم حذف شده است."
          );
        }

        await rememberUser(ctx);

        if (!(await checkMembership(ctx))) {
          return ctx.reply(
            "برای دریافت فیلم ابتدا عضو کانال شو.",
            {
              reply_markup: membershipKeyboard(code)
            }
          );
        }

        return sendFilm(ctx, film);

      } catch (e) {
        console.error("Start error:", e);
        return ctx.reply("خطا در بررسی عضویت یا دریافت فیلم.");
      }
    });

    bot.callbackQuery(/^check_([a-f0-9]{16})$/, async ctx => {
      const code = ctx.match[1];

      try {
        const film = await getFilm(code);

        if (!film) {
          return ctx.answerCallbackQuery({
            text: "فیلم پیدا نشد.",
            show_alert: true
          });
        }

        if (!(await checkMembership(ctx))) {
          return ctx.answerCallbackQuery({
            text: "هنوز عضو کانال نیستی.",
            show_alert: true
          });
        }

        await ctx.answerCallbackQuery({
          text: "عضویت تأیید شد."
        });

        await rememberUser(ctx);
        return sendFilm(ctx, film);

      } catch (e) {
        console.error("Membership error:", e);

        return ctx.answerCallbackQuery({
          text: "بررسی عضویت ناموفق بود.",
          show_alert: true
        });
      }
    });

    bot.command("help", ctx => {
      if (!isAdmin(ctx)) return;

      return ctx.reply(
        "دستورات مدیریت:\n\n" +
        "/list - فهرست فیلم‌ها\n" +
        "/stats - آمار ربات\n" +
        "/delete CODE - حذف فیلم\n" +
        "/rename CODE عنوان جدید - تغییر نام\n" +
        "/id - شناسه تلگرام\n\n" +
        "کاربران برای درخواست فیلم:\n" +
        "/request نام فیلم"
      );
    });

    bot.command("id", ctx => {
      return ctx.reply(`شناسه شما: ${ctx.from.id}`);
    });

    bot.command("stats", async ctx => {
      if (!isAdmin(ctx)) return;

      const [films, users] = await Promise.all([
        supabase
          .from("films")
          .select("downloads", { count: "exact" }),

        supabase
          .from("users")
          .select("telegram_id", {
            count: "exact",
            head: true
          })
      ]);

      if (films.error || users.error) {
        console.error(films.error || users.error);
        return ctx.reply("خطا در دریافت آمار.");
      }

      const total = (films.data || []).reduce(
        (sum, film) => sum + Number(film.downloads || 0),
        0
      );

      return ctx.reply(
        `آمار ربات:\n\n` +
        `تعداد فیلم‌ها: ${films.count || 0}\n` +
        `تعداد کاربران: ${users.count || 0}\n` +
        `مجموع دریافت‌ها: ${total}`
      );
    });

    bot.command("list", async ctx => {
      if (!isAdmin(ctx)) return;

      const { data, error } = await supabase
        .from("films")
        .select("code,title,downloads")
        .order("created_at", { ascending: false });

      if (error) {
        console.error(error);
        return ctx.reply("خطا در دریافت فهرست فیلم‌ها.");
      }

      if (!data || data.length === 0) {
        return ctx.reply("هنوز فیلمی ثبت نشده است.");
      }

      const result = data.map(film =>
        `${film.title}\nکد: ${film.code}\nدریافت: ${film.downloads || 0}`
      ).join("\n\n");

      return ctx.reply(result.slice(0, 3900));
    });

    bot.command("delete", async ctx => {
      if (!isAdmin(ctx)) return;

      const code = String(ctx.match || "").trim();

      if (!code) {
        return ctx.reply("مثال:\n/delete abc123");
      }

      const { data, error } = await supabase
        .from("films")
        .delete()
        .eq("code", code)
        .select("code");

      if (error) {
        console.error(error);
        return ctx.reply("خطا در حذف فیلم.");
      }

      return ctx.reply(
        data.length ? "فیلم حذف شد." : "کد پیدا نشد."
      );
    });

    bot.command("rename", async ctx => {
      if (!isAdmin(ctx)) return;

      const match = String(ctx.match || "")
        .trim()
        .match(/^(\S+)\s+([\s\S]+)$/);

      if (!match) {
        return ctx.reply(
          "مثال:\n/rename abc123 نام جدید فیلم"
        );
      }

      const { data, error } = await supabase
        .from("films")
        .update({ title: match[2].trim() })
        .eq("code", match[1])
        .select("code");

      if (error) {
        console.error(error);
        return ctx.reply("خطا در تغییر نام.");
      }

      return ctx.reply(
        data.length ? "نام فیلم تغییر کرد." : "کد پیدا نشد."
      );
    });

    async function addMedia(ctx) {
      if (!isAdmin(ctx)) return;

      const video = ctx.message.video;
      const document = ctx.message.document;
      const media = video || document;

      if (!media) return;

      const film = {
        code: createCode(),
        title:
          ctx.message.caption ||
          media.file_name ||
          "فیلم بدون عنوان",
        file_id: media.file_id,
        type: video ? "video" : "document",
        downloads: 0
      };

      const { error } = await supabase
        .from("films")
        .insert(film);

      if (error) {
        console.error("Film save error:", error);
        return ctx.reply("ذخیره فیلم ناموفق بود.");
      }

      const me = await ctx.api.getMe();

      return ctx.reply(
        `فیلم ثبت شد!\n\n` +
        `عنوان: ${film.title}\n\n` +
        `لینک دریافت:\n` +
        `https://t.me/${me.username}?start=${film.code}`
      );
    }

    bot.on("message:video", addMedia);
    bot.on("message:document", addMedia);

    try {
      const handleUpdate = webhookCallback(
        bot,
        "cloudflare-mod",
        { secretToken: env.WEBHOOK_SECRET }
      );

      return await handleUpdate(request);

    } catch (e) {
      console.error("Webhook error:", e);
      return new Response("Webhook error", { status: 500 });
    }
  }
};
