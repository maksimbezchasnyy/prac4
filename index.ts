import { Bot, session, Context, SessionFlavor, Keyboard } from "grammy";
import "dotenv/config";
import { Database } from "bun:sqlite";

// 1) Initialize SQLite
const db = new Database("bot.sqlite");

// Create tables if they don't exist
db.run(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id INTEGER PRIMARY KEY,
    age INTEGER,
    weight REAL,
    height REAL,
    sex TEXT,
    activity_level TEXT,
    bmr REAL,
    tdee REAL
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS meals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    raw_text TEXT,
    notes TEXT,
    calories_estimated REAL DEFAULT 0,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(telegram_id)
  )
`);

// Migration: Add notes column if it doesn't exist (if table was created before)
try {
  db.run("ALTER TABLE meals ADD COLUMN notes TEXT");
} catch (e) {
  // Column already exists or other error
}

// Session data structure
interface SessionData {
  step?: "age" | "height" | "weight" | "sex" | "activity" | "add_meal";
  age?: number;
  height?: number;
  weight?: number;
  sex?: "male" | "female";
  activity?: "low" | "light" | "medium" | "high";
}

type MyContext = Context & SessionFlavor<SessionData>;

const activityMultipliers = {
  low: 1.2,
  light: 1.375,
  medium: 1.55,
  high: 1.725,
};

const calculateBMR = (weight: number, height: number, age: number, sex: "male" | "female"): number => {
  return sex === "male"
    ? 10 * weight + 6.25 * height - 5 * age + 5
    : 10 * weight + 6.25 * height - 5 * age - 161;
};

const calculateTDEE = (bmr: number, activity: keyof typeof activityMultipliers): number => {
  return bmr * activityMultipliers[activity];
};

// Keyboards
const sexKeyboard = new Keyboard().text("male").text("female").oneTime().resized();
const activityKeyboard = new Keyboard()
  .text("low").text("light").row()
  .text("medium").text("high")
  .oneTime().resized();

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("❌ Error: Please provide BOT_TOKEN in .env");
  process.exit(1);
}

const bot = new Bot<MyContext>(token);
bot.use(session({ initial: (): SessionData => ({}) }));

// Commands
bot.command("start", (ctx) => {
  ctx.reply("Привіт! 👋 Я твій фітнес-бот. Використовуй /set_profile для налаштувань або /add_meal для логування їжі.");
});

bot.command("help", (ctx) => {
  ctx.reply(`🤖 <b>Доступні команди:</b>

/start — Почати роботу
/help — Список команд
/set_profile — Налаштувати профіль (вік, вага, зріст)
/my_profile — Переглянути свій профіль
/add_meal — Додати прийом їжі
/today — Переглянути їжу за сьогодні`, { parse_mode: "HTML" });
});

bot.command("set_profile", async (ctx) => {
  ctx.session.step = "age";
  await ctx.reply("1️⃣ Введіть ваш вік (10-100):", { reply_markup: { remove_keyboard: true } });
});

bot.command("my_profile", (ctx) => {
  const user = db.query("SELECT * FROM users WHERE telegram_id = ?").get(ctx.from?.id) as any;
  if (!user) {
    return ctx.reply("❌ Профіль не налаштований. Використовуйте /set_profile.");
  }

  ctx.reply(`📊 Ваш профіль:
Вік: ${user.age}
Зріст: ${user.height} см
Вага: ${user.weight} кг
Стать: ${user.sex === "male" ? "чоловік" : "жінка"}
Активність: ${user.activity_level}
BMR: ${user.bmr.toFixed(2)} ккал
TDEE: ${user.tdee.toFixed(2)} ккал`);
});

bot.command("add_meal", async (ctx) => {
  ctx.session.step = "add_meal";
  await ctx.reply("📝 Що ви їли? (Наприклад: 2 яйця і тост). Можна також додати опис через кому.");
});

bot.command("today", (ctx) => {
  const userId = ctx.from?.id;
  // Get meals for today (using SQLite date function)
  const meals = db.query(`
    SELECT raw_text, notes, calories_estimated, timestamp 
    FROM meals 
    WHERE user_id = ? AND date(timestamp, 'localtime') = date('now', 'localtime')
  `).all(userId) as any[];

  if (meals.length === 0) {
    return ctx.reply("🥗 Сьогодні ще немає записаних прийомів їжі.");
  }

  let totalCalories = 0;
  const list = meals.map((m) => {
    totalCalories += m.calories_estimated;
    const time = new Date(m.timestamp).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
    const noteText = m.notes ? ` <i>(${m.notes})</i>` : "";
    return `🔹 ${m.raw_text}${noteText} [${time}] — ${m.calories_estimated} kcal`;
  }).join("\n");

  ctx.reply(`📅 <b>Сьогодні ви зʼїли:</b>\n\n${list}\n\n🔥 <b>Всього: ${totalCalories.toFixed(1)} kcal</b>`, { parse_mode: "HTML" });
});

// Message handling
bot.on("message:text", async (ctx) => {
  const step = ctx.session.step;
  const text = ctx.message.text;

  if (!step) return;

  switch (step) {
    case "age":
      const age = parseInt(text);
      if (isNaN(age) || age < 10 || age > 100) return ctx.reply("❌ Введіть число від 10 до 100:");
      ctx.session.age = age;
      ctx.session.step = "height";
      await ctx.reply("2️⃣ Введіть ваш зріст (100-250):");
      break;

    case "height":
      const height = parseInt(text);
      if (isNaN(height) || height < 100 || height > 250) return ctx.reply("❌ Введіть число від 100 до 250:");
      ctx.session.height = height;
      ctx.session.step = "weight";
      await ctx.reply("3️⃣ Введіть вашу вагу (30-300):");
      break;

    case "weight":
      const weight = parseFloat(text);
      if (isNaN(weight) || weight < 30 || weight > 300) return ctx.reply("❌ Введіть число від 30 до 300:");
      ctx.session.weight = weight;
      ctx.session.step = "sex";
      await ctx.reply("4️⃣ Оберіть вашу стать:", { reply_markup: sexKeyboard });
      break;

    case "sex":
      if (text !== "male" && text !== "female") return ctx.reply("❌ Оберіть стать кнопкою:", { reply_markup: sexKeyboard });
      ctx.session.sex = text as "male" | "female";
      ctx.session.step = "activity";
      await ctx.reply("5️⃣ Оберіть рівень активності:", { reply_markup: activityKeyboard });
      break;

    case "activity":
      if (!(text in activityMultipliers)) return ctx.reply("❌ Оберіть рівень кнопкою:", { reply_markup: activityKeyboard });
      const activity = text as keyof typeof activityMultipliers;
      const bmr = calculateBMR(ctx.session.weight!, ctx.session.height!, ctx.session.age!, ctx.session.sex!);
      const tdee = calculateTDEE(bmr, activity);

      // Save to SQLite
      db.run(`
        INSERT OR REPLACE INTO users (telegram_id, age, weight, height, sex, activity_level, bmr, tdee)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [ctx.from.id, ctx.session.age, ctx.session.weight, ctx.session.height, ctx.session.sex, activity, bmr, tdee]);

      ctx.session.step = undefined;
      await ctx.reply(`🎉 Профіль збережено!
BMR: ${bmr.toFixed(2)} ккал
TDEE: ${tdee.toFixed(2)} ккал`, { reply_markup: { remove_keyboard: true } });
      break;

    case "add_meal":
      const [meal, ...notesArray] = text.split(",");
      const notes = notesArray.join(",").trim() || null;
      
      db.run("INSERT INTO meals (user_id, raw_text, notes, calories_estimated, timestamp) VALUES (?, ?, ?, ?, ?)", 
        [ctx.from.id, meal.trim(), notes, 0, new Date().toISOString()]);
      
      ctx.session.step = undefined;
      await ctx.reply("Прийом їжі збережено ✅");
      break;
  }
});

bot.catch((err) => {
  console.error("Error in bot:", err);
});

console.log("🚀 Бот у папці prac4 запущений...");
bot.start({ onStart: () => console.log("Bot connection established!") });
