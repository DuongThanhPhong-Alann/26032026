const nodemailer = require("nodemailer");


function hasMailtrapApiToken() {
    return Boolean(process.env.MAILTRAP_API_TOKEN || process.env.MAILTRAP_API_KEY);
}

function getFrom() {
    return {
        email: process.env.MAIL_FROM || "no-reply@example.com",
        name: process.env.MAIL_FROM_NAME || undefined,
    };
}

function getSmtpTransporter() {
    return nodemailer.createTransport({
        host: process.env.MAIL_HOST || "sandbox.smtp.mailtrap.io",
        port: Number(process.env.MAIL_PORT || 25),
        secure: String(process.env.MAIL_SECURE || "false").toLowerCase() === "true",
        // If MAIL_USER isn't provided, nodemailer will try unauthenticated SMTP.
        auth: process.env.MAIL_USER
            ? {
                user: process.env.MAIL_USER,
                pass: process.env.MAIL_PASS || "",
            }
            : undefined,
    });
}

async function sendViaMailtrapApi({ to, subject, text, html, category }) {
    const from = getFrom();
    const token = process.env.MAILTRAP_API_TOKEN || process.env.MAILTRAP_API_KEY;

    const recipients = Array.isArray(to) ? to : [{ email: to }];
    const payload = JSON.stringify({
        from: from.name ? from : { email: from.email },
        to: recipients,
        subject,
        text,
        html,
        category: category || "App",
    });

    // Mailtrap transactional API endpoint.
    // Kept dependency-free to avoid peer-dep conflicts with nodemailer.
    const https = require("https");
    const options = {
        method: "POST",
        hostname: "send.api.mailtrap.io",
        path: "/api/send",
        headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            // Mailtrap accepts API token header; we also include Bearer for compatibility.
            "Api-Token": token,
            Authorization: `Bearer ${token}`,
        },
    };

    return await new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                    try {
                        resolve(data ? JSON.parse(data) : { ok: true });
                    } catch (_) {
                        resolve({ ok: true, raw: data });
                    }
                    return;
                }
                reject(new Error(`Mailtrap API error ${res.statusCode}: ${data}`));
            });
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}

async function sendViaSmtp({ to, subject, text, html }) {
    const transporter = getSmtpTransporter();
    const from = getFrom();
    const info = await transporter.sendMail({
        from: from.name ? `"${from.name}" <${from.email}>` : from.email,
        to,
        subject,
        text,
        html,
    });
    return info;
}

module.exports = {
    sendMail: async function (to, url) {
        const subject = "reset password URL";
        const text = "click vao day de doi pass";
        const html = "click vao <a href=" + url + ">day</a> de doi pass";

        const info = hasMailtrapApiToken()
            ? await sendViaMailtrapApi({ to, subject, text, html, category: "Reset Password" })
            : await sendViaSmtp({ to, subject, text, html });

        // SMTP returns messageId; Mailtrap SDK returns its own response object.
        console.log("Message sent:", info && (info.messageId || info));
        return info;
    },

    // Send an initial password for imported users.
    sendPasswordMail: async function (to, username, password) {
        const subject = "Thong tin tai khoan";
        const text = `Tai khoan cua ban da duoc tao.\n\nUsername: ${username}\nPassword: ${password}\n\nVui long doi password sau khi dang nhap.`;
        const html = [
            "<p>Tai khoan cua ban da duoc tao.</p>",
            `<p><b>Username:</b> ${String(username)}</p>`,
            `<p><b>Password:</b> ${String(password)}</p>`,
            "<p>Vui long doi password sau khi dang nhap.</p>",
        ].join("");

        const info = hasMailtrapApiToken()
            ? await sendViaMailtrapApi({ to, subject, text, html, category: "User Import" })
            : await sendViaSmtp({ to, subject, text, html });

        console.log("Message sent:", info && (info.messageId || info));
        return info;
    }
}
