
import { Bot, InlineKeyboard, webhookCallback } from "grammy";
import { createClient } from "@supabase/supabase-js";

const CHANNEL = "@film_As1";
const CHANNEL_LINK = "https://t.me/film_As1";

const AWAITING_TITLE = "__awaiting_title__";

function createCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes)
    .map(x => x.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeQuality(value) {
  const text = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/\s/g, "");

  if (/^(144|240|360|480|540|576|720|1080|1440|2160)$/.test(text)) {
    return text + "p";
  }

  if (/^(144|240|360|480|540|576|720|1080|1440|2160)p$/.test(text)) {
    return text;
  }

  if (/^(2k|4k|8k)$/.test(text)) {
    return text.toUpperCase();
  }

  if (text === "original" || text === "اصل") {
    return "اصلی";
  }

  return null;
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

    async function getUploadSession(adminId) {
      const { data, error } = await supabase
        .from("upload_sessions")
        .select("*")
        .eq("admin_telegram_id", String(adminId))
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

    function membershipKeyboard(code) {
      return new InlineKeyboard()
        .url("عضویت در کانال", CHANNEL_LINK)
        .row()
        .text("عضو شدم، بررسی کن", `check_${code}`);
    }

    function qualityKeyboard(film) {
      const keyboard = new InlineKeyboard();

      film.variants.forEach((variant, index) => {
        keyboard.text(
          `🎬 ${variant.quality}`,
          `q_${film.code}_${index}`
        ).row();
      });

      return keyboard;
    }

    async function showFilmOptions(ctx, film) {
      if (Array.isArray(film.variants) && film.variants.length > 0) {
        return ctx.reply(
          `🎬 ${film.title}\n\nکیفیت مورد نظرت رو انتخاب کن:`,
          { reply_markup: qualityKeyboard(film) }
        );
      }

      // پشتیبانی از فیلم‌های قدیمی
      return sendFilm(ctx, film);
    }

    async function sendFilm(ctx, film, variant = null) {
      const fileId = variant ? variant.file_id : film.file_id;
      const type = variant ? variant.type : film.type;

      const { error } = await supabase
        .from("films")
        .update({
          downloads: (Number(film.downloads) || 0) + 1
        })
        .eq("code", film.code);

      if (error) {
        console.error("Download count error:", error);
      }

      if (type === "video") {
        return ctx.replyWithVideo(fileId, {
          caption: film.title
        });
      }

      return ctx.replyWithDocument(fileId, {
        caption: film.title
      });
    }

    async function finishUpload(ctx) {
      const session = await getUploadSession(ctx.from.id);

      if (!session) {
        return ctx.reply("آپلود فعالی نداری.");
      }

      if (session.pending_quality === AWAITING_TITLE) {
        return ctx.reply("اول عنوان فیلم رو ارسال کن.");
      }

      if (session.pending_file_id) {
        return ctx.reply(
          "اول کیفیت نسخه فعلی رو مشخص کن."
        );
      }

      const variants = Array.isArray(session.variants)
        ? session.variants
        : [];

      if (variants.length === 0) {
        return ctx.reply("هنوز هیچ نسخه‌ای ثبت نشده است.");
      }

      const film = {
        code: createCode(),
        title: session.title,
        file_id: variants[0].file_id,
        type: variants[0].type,
        downloads: 0,
        variants
      };

      const { error } = await supabase
        .from("films")
        .insert(film);

      if (error) {
        console.error("Film save error:", error);
        return ctx.reply("ذخیره فیلم ناموفق بود. دوباره تلاش کن.");
      }

      const { error: deleteError } = await supabase
        .from("upload_sessions")
        .delete()
        .eq("admin_telegram_id", String(ctx.from.id));

      if (deleteError) {
        console.error("Session delete error:", deleteError);
      }

      const me = await ctx.api.getMe();

      return ctx.reply(
        `✅ فیلم با موفقیت ثبت شد!\n\n` +
        `🎬 عنوان: ${film.title}\n` +
        `📦 تعداد نسخه‌ها: ${variants.length}\n` +
        `🎞 کیفیت‌ها: ${variants.map(v => v.quality).join("، ")}\n\n` +
        `🔗 لینک اختصاصی فیلم:\n` +
        `https://t.me/${me.username}?start=${film.code}`
      );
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
            "Request notification error:",
            adminId,
            e?.description || e?.message || String(e)
          );
        }
      }

      if (sent) {
        return ctx.reply(
          "✅ درخواست فیلمت برای مدیران ارسال شد.\n\nممنون از پیشنهادت ❤️"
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
            "سلام مدیر! 🎬\n\n" +
            "برای ثبت فیلم، ویدئو یا سند را ارسال کن.\n\n" +
            "دستورات:\n" +
            "/done - پایان ثبت فیلم\n" +
            "/cancel - لغو ثبت فیلم\n" +
            "/help - راهنما"
          );
        }

        return ctx.reply(
          "🎬 به Film_As1 خوش آمدی!\n\n" +
          "برای دریافت فیلم، لینک اختصاصی آن را باز کن.\n\n" +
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

        return showFilmOptions(ctx, film);

      } catch (e) {
        console.error("Start error:", e);
        return ctx.reply("خطا در بررسی عضویت یا دریافت فیلم.");
      }
    });

    // بررسی عضویت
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

        return showFilmOptions(ctx, film);

      } catch (e) {
        console.error("Membership error:", e);

        return ctx.answerCallbackQuery({
          text: "بررسی عضویت ناموفق بود.",
          show_alert: true
        });
      }
    });

    // انتخاب کیفیت فیلم
    bot.callbackQuery(/^q_([a-f0-9]{16})_(\d+)$/, async ctx => {
      const code = ctx.match[1];
      const index = Number(ctx.match[2]);

      try {
        const film = await getFilm(code);

        if (!film || !Array.isArray(film.variants)) {
          return ctx.answerCallbackQuery({
            text: "فیلم پیدا نشد.",
            show_alert: true
          });
        }

        if (!(await checkMembership(ctx))) {
          return ctx.answerCallbackQuery({
            text: "ابتدا باید عضو کانال شوی.",
            show_alert: true
          });
        }

        const variant = film.variants[index];

        if (!variant) {
          return ctx.answerCallbackQuery({
            text: "این کیفیت موجود نیست.",
            show_alert: true
          });
        }

        await ctx.answerCallbackQuery({
          text: `در حال ارسال نسخه ${variant.quality}`
        });

        await rememberUser(ctx);

        return sendFilm(ctx, film, variant);

      } catch (e) {
        console.error("Quality selection error:", e);

        return ctx.answerCallbackQuery({
          text: "ارسال فیلم ناموفق بود.",
          show_alert: true
        });
      }
    });

    // راهنمای مدیر
    bot.command("help", ctx => {
      if (!isAdmin(ctx)) return;

      return ctx.reply(
        "🎬 راهنمای مدیریت Film_As1\n\n" +
        "ثبت فیلم:\n" +
        "1. ویدئو یا سند را ارسال کن.\n" +
        "2. اگر کپشن نداشته باشد، عنوان را بفرست.\n" +
        "3. کیفیت نسخه را بفرست؛ مثلاً 720p.\n" +
        "4. نسخه‌های بعدی را ارسال کن.\n" +
        "5. برای پایان /done را بزن.\n\n" +
        "دستورات:\n" +
        "/done - پایان ثبت فیلم\n" +
        "/cancel - لغو ثبت فیلم\n" +
        "/list - فهرست فیلم‌ها\n" +
        "/stats - آمار ربات\n" +
        "/delete CODE - حذف فیلم\n" +
        "/rename CODE عنوان جدید - تغییر نام\n" +
        "/id - شناسه تلگرام\n\n" +
        "درخواست کاربران:\n" +
        "/request نام فیلم"
      );
    });

    bot.command("id", ctx => {
      return ctx.reply(`شناسه شما: ${ctx.from.id}`);
    });

    // آمار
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
        `📊 آمار ربات:\n\n` +
        `تعداد فیلم‌ها: ${films.count || 0}\n` +
        `تعداد کاربران: ${users.count || 0}\n` +
        `مجموع دریافت‌ها: ${total}`
      );
    });

    // فهرست فیلم‌ها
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

    // حذف فیلم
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

    // تغییر نام فیلم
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

    // پایان ثبت فیلم
    bot.command("done", async ctx => {
      if (!isAdmin(ctx)) return;
      return finishUpload(ctx);
    });

    // لغو ثبت فیلم
    bot.command("cancel", async ctx => {
      if (!isAdmin(ctx)) return;

      const { error } = await supabase
        .from("upload_sessions")
        .delete()
        .eq("admin_telegram_id", String(ctx.from.id));

      if (error) {
        console.error("Cancel upload error:", error);
        return ctx.reply("لغو ثبت ناموفق بود.");
      }

      return ctx.reply("ثبت فیلم لغو شد.");
    });

    // دریافت فایل فیلم از مدیر
    async function addMedia(ctx) {
      if (!isAdmin(ctx)) return;

      const video = ctx.message.video;
      const document = ctx.message.document;
      const media = video || document;

      if (!media) return;

      try {
        const adminId = String(ctx.from.id);
        const session = await getUploadSession(adminId);

        if (session?.pending_file_id) {
          return ctx.reply(
            "اول کیفیت نسخه قبلی رو مشخص کن."
          );
        }

        const fileType = video ? "video" : "document";

        if (!session) {
          const caption = String(ctx.message.caption || "").trim();

          const newSession = {
            admin_telegram_id: adminId,
            title: caption || "در انتظار عنوان",
            variants: [],
            pending_file_id: media.file_id,
            pending_type: fileType,
            pending_quality: caption ? null : AWAITING_TITLE,
            updated_at: new Date().toISOString()
          };

          const { error } = await supabase
            .from("upload_sessions")
            .insert(newSession);

          if (error) throw error;

          if (!caption) {
            return ctx.reply(
              "🎬 فایل دریافت شد.\n\n" +
              "عنوان فیلم رو ارسال کن:"
            );
          }

          return ctx.reply(
            `عنوان فیلم: ${caption}\n\n` +
            "حالا کیفیت این نسخه رو بفرست؛ مثلاً 720p"
          );
        }

        if (session.pending_quality === AWAITING_TITLE) {
          return ctx.reply(
            "اول عنوان فیلم رو ارسال کن."
          );
        }

        const { error } = await supabase
          .from("upload_sessions")
          .update({
            pending_file_id: media.file_id,
            pending_type: fileType,
            pending_quality: null,
            updated_at: new Date().toISOString()
          })
          .eq("admin_telegram_id", adminId);

        if (error) throw error;

        return ctx.reply(
          "📦 نسخه جدید دریافت شد.\n\n" +
          "کیفیت این نسخه رو بفرست؛ مثلاً 1080p"
        );

      } catch (e) {
        console.error("Media upload error:", e);
        return ctx.reply("دریافت فایل ناموفق بود.");
      }
    }

    bot.on("message:video", addMedia);
    bot.on("message:document", addMedia);

    // دریافت عنوان یا کیفیت از مدیر
    bot.on("message:text", async ctx => {
      if (!isAdmin(ctx)) return;

      const text = String(ctx.message.text || "").trim();

      if (!text || text.startsWith("/")) return;

      try {
        const session = await getUploadSession(ctx.from.id);

        if (!session) return;

        if (session.pending_quality === AWAITING_TITLE) {
          if (text.length > 200) {
            return ctx.reply("عنوان فیلم خیلی طولانی است.");
          }

          const { error } = await supabase
            .from("upload_sessions")
            .update({
              title: text,
              pending_quality: null,
              updated_at: new Date().toISOString()
            })
            .eq("admin_telegram_id", String(ctx.from.id));

          if (error) throw error;

          return ctx.reply(
            `عنوان ثبت شد: ${text}\n\n` +
            "حالا کیفیت نسخه رو بفرست؛ مثلاً 720p"
          );
        }

        if (!session.pending_file_id) return;

        const quality = normalizeQuality(text);

        if (!quality) {
          return ctx.reply(
            "کیفیت رو به شکل معتبر بفرست.\n\n" +
            "مثال‌ها: 480p، 720p، 1080p، 2K، 4K"
          );
        }

        const variants = Array.isArray(session.variants)
          ? [...session.variants]
          : [];

        if (variants.some(v => v.quality === quality)) {
          return ctx.reply(
            "این کیفیت قبلاً ثبت شده. کیفیت دیگری انتخاب کن."
          );
        }

        variants.push({
          quality,
          file_id: session.pending_file_id,
          type: session.pending_type
        });

        const { error } = await supabase
          .from("upload_sessions")
          .update({
            variants,
            pending_file_id: null,
            pending_type: null,
            pending_quality: null,
            updated_at: new Date().toISOString()
          })
          .eq("admin_telegram_id", String(ctx.from.id));

        if (error) throw error;

        return ctx.reply(
          `✅ نسخه ${quality} ثبت شد.\n\n` +
          `تعداد نسخه‌های ثبت‌شده: ${variants.length}\n\n` +
          "نسخه بعدی رو بفرست یا برای پایان ثبت دستور /done رو بزن."
        );

      } catch (e) {
        console.error("Upload text error:", e);
        return ctx.reply("ثبت اطلاعات ناموفق بود.");
      }
    });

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
