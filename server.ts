import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import cron from "node-cron";
import nodemailer from "nodemailer";
import admin from "firebase-admin";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  console.log("Starting server initialization...");

  // Health check route
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", time: new Date().toISOString() });
  });

  try {
    // Initialize Firebase Admin
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      
      if (!admin.apps.length) {
        admin.initializeApp({
          projectId: firebaseConfig.projectId,
        });
        console.log("Firebase Admin initialized for project:", firebaseConfig.projectId);
      }
    } else {
      console.warn("firebase-applet-config.json not found. Backup features may not work.");
    }
  } catch (err) {
    console.error("Failed to initialize Firebase Admin:", err);
  }

  // Function to send backup email
  const sendBackupEmail = async () => {
    console.log("Starting daily backup process...");
    try {
      const configPath = path.join(process.cwd(), "firebase-applet-config.json");
      if (!fs.existsSync(configPath)) return;
      
      const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      const dbId = firebaseConfig.firestoreDatabaseId;
      
      // Get Firestore instance (support named databases)
      const db = dbId ? admin.firestore(dbId) : admin.firestore();
      const statsRef = db.collection("production_stats");
      
      // Get last 24h stats
      const yesterday = new Date();
      yesterday.setHours(yesterday.getHours() - 24);
      
      const snapshot = await statsRef.where("movedAt", ">=", yesterday.getTime()).get();
      const stats = snapshot.docs.map(doc => doc.data());

      if (stats.length === 0) {
        console.log("No production stats to backup today.");
        return;
      }

      const headers = ["Data", "REF", "Descricao", "Quantidade"];
      const rows = stats.map(s => [
        new Date(s.movedAt).toLocaleString("pt-BR"),
        s.ref,
        s.description,
        s.quantity
      ]);
      const csv = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");

      let smtpHost = process.env.SMTP_HOST || "smtp.gmail.com";
      let smtpPort = parseInt(process.env.SMTP_PORT || "587");
      let smtpUser = process.env.SMTP_USER;
      let smtpPass = process.env.SMTP_PASS;
      let backupEmail = "contato@distribuidoracoral.com.br";

      try {
        const settingsDoc = await db.collection("settings").doc("backup").get();
        if (settingsDoc.exists) {
          const data = settingsDoc.data();
          if (data?.smtpHost) smtpHost = data.smtpHost;
          if (data?.smtpPort) smtpPort = parseInt(data.smtpPort);
          if (data?.smtpUser) smtpUser = data.smtpUser;
          if (data?.smtpPass) smtpPass = data.smtpPass;
          if (data?.backupEmail) backupEmail = data.backupEmail;
        }
      } catch (e) {
        console.warn("Could not fetch backup settings from Firestore", e);
      }

      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: false,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });

      const mailOptions = {
        from: smtpUser || "backup@distribuidoracoral.com.br",
        to: backupEmail,
        subject: `Backup de Produção Diário - ${new Date().toLocaleDateString("pt-BR")}`,
        text: `Segue em anexo o backup da produção das últimas 24 horas.\nTotal de registros: ${stats.length}`,
        attachments: [
          {
            filename: `backup_producao_${new Date().toISOString().split('T')[0]}.csv`,
            content: csv
          }
        ]
      };

      if (smtpUser && smtpPass) {
        await transporter.sendMail(mailOptions);
        console.log("Backup email sent successfully.");
      } else {
        console.warn("SMTP credentials not configured. Backup generated but not sent.");
      }
    } catch (error) {
      console.error("Error during backup:", error);
    }
  };

  // Schedule backup at 23:00 every day
  cron.schedule("0 23 * * *", () => {
    sendBackupEmail();
  });

  // API Route to trigger manual backup
  app.get("/api/download-backup", async (req, res) => {
    try {
      const configPath = path.join(process.cwd(), "firebase-applet-config.json");
      if (!fs.existsSync(configPath)) {
        res.status(500).send("No firebase config found");
        return;
      }
      
      const firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      const dbId = firebaseConfig.firestoreDatabaseId;
      const db = dbId ? admin.firestore(dbId) : admin.firestore();
      const statsRef = db.collection("production_stats");
      
      const snapshot = await statsRef.get();
      const stats = snapshot.docs.map(doc => doc.data());
      
      const headers = ["Data", "REF", "Descricao", "Quantidade"];
      const rows = stats.map(s => [
        new Date(s.movedAt).toLocaleString("pt-BR"),
        s.ref,
        s.description,
        s.quantity
      ]);
      const csv = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
      
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename=backup_producao_completo.csv`);
      res.send(csv);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to generate backup" });
    }
  });

  app.post("/api/trigger-backup", async (req, res) => {
    try {
      await sendBackupEmail();
      res.json({ message: "Backup triggered" });
    } catch (err) {
      res.status(500).json({ error: "Failed to trigger backup" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    console.log("Initializing Vite middleware...");
    const vite = await createViteServer({
      server: { 
        middlewareMode: true,
        hmr: false
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error("Critical server startup error:", err);
});

