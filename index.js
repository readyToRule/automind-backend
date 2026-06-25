
const express = require("express");
const axios = require("axios");
const cors = require("cors");
require("dotenv").config();

const Groq = require("groq-sdk");

// --- NEW IMPORTS ---
const multer = require("multer");
const mammoth = require("mammoth");
const docx = require("docx");
const { Document, Packer, Paragraph, TextRun } = docx;

const app = express();

app.use(express.json());
app.use(cors());

// --- NEW MIDDLEWARE SETUP ---
// Using memory storage so Vercel/Render/etc. don't need a physical file system
const upload = multer({ storage: multer.memoryStorage() });

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

async function generateAIResponse(prompt) {
  const completion = await groq.chat.completions.create({
    model: "llama-3.3-70b-versatile",
    messages: [
      {
        role: "user",
        content: prompt,
      },
    ],
  });

  return completion.choices[0].message.content;
}

const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;

app.get("/", (req, res) => {
  res.send("AutoMind AI backend running with Groq");
});

app.get("/test-fsd", async (req, res) => {
  // ... (Keep your existing /test-fsd code as is)
});

app.get("/webhook", (req, res) => {
   // ... (Keep your existing GET /webhook code as is)
});

app.post("/webhook", async (req, res) => {
   // ... (Keep your existing POST /webhook code as is)
});

// --- UPDATED FSD GENERATION ROUTE ---
app.post("/generate-fsd", upload.single("file"), async (req, res) => {
  try {
    const { requirement, template } = req.body;
    const file = req.file; // This comes from multer

    if (!requirement || requirement.trim() === "") {
      return res.status(400).json({ error: "Requirement is required" });
    }

    // 1. Determine formatting instructions based on user input
    let formatInstructions = `
Generate the FSD in this default format:
1. Document Purpose
2. Functional Overview
3. Scope
4. User Roles
5. User Journey
6. Functional Requirements
7. Field-Level Validations
8. Business Rules
9. API / Integration Touchpoints
10. Error / Exception Scenarios
11. Assumptions
12. Dependencies
13. Acceptance Criteria
14. Open Questions
`;

    if (file) {
      // Extract text from the uploaded .docx to feed as structure to the AI
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      formatInstructions = `Generate the FSD strictly following the exact structure and headings from this template:\n\n${result.value}`;
    } else if (template && template.trim() !== "") {
      // Use the manually typed template text
      formatInstructions = `Generate the FSD strictly following this custom format structure:\n\n${template}`;
    }

    // 2. Build the final prompt
    const prompt = `
You are a senior Business Analyst.
Convert the user's business requirement into a detailed Functional Specification Document.

Important:
- Use the exact requirement provided by the user.
- Expand the requirement logically into practical FSD content.
- Do not leave sections blank. Make reasonable assumptions if needed.
- Write in professional BA language.

User Requirement:
${requirement}

${formatInstructions}
`;

    // 3. Generate content with Groq
    const fsdText = await generateAIResponse(prompt);

    // 4. Send back a .docx file OR standard text
    if (file) {
      // Break the AI text into paragraphs to create a Word Document
      const paragraphs = fsdText.split("\n").map((line) => {
        return new Paragraph({
          children: [new TextRun(line)],
        });
      });

      const doc = new Document({
        sections: [
          {
            properties: {},
            children: paragraphs,
          },
        ],
      });

      // Package it into a buffer and send it as a file download
      const b64string = await Packer.toBase64String(doc);
      const buffer = Buffer.from(b64string, "base64");

      res.setHeader("Content-Disposition", "attachment; filename=Generated_FSD.docx");
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      return res.send(buffer);
    }

    // Fallback: If no file was uploaded, just send the JSON text for the frontend text box
    res.json({ fsd: fsdText });

  } catch (error) {
    console.error("FSD generation error:", error.response?.data || error.message);
    res.status(500).json({
      error: "Failed to generate FSD",
      details: error.response?.data || error.message,
    });
  }
});

// --- NEW TEST CASE GENERATION ROUTE ---
app.post("/generate-test-cases", async (req, res) => {
  try {
    const { requirement } = req.body;

    if (!requirement || requirement.trim() === "") {
      return res.status(400).json({ error: "Requirement is required" });
    }

    const prompt = `
You are a Senior QA Automation Engineer.
Analyze the following business requirement and generate a comprehensive suite of Test Cases.

Important Guidelines:
- Cover Positive, Negative, and Edge-case scenarios.
- Format the output clearly.

User Requirement:
${requirement}

Please output the test cases in the following structured format for each case:
**Test Case ID:** (e.g., TC-001)
**Title:** **Test Type:** (Functional, UI, Security, etc.)
**Pre-conditions:**
**Test Steps:**
1. 
2. 
**Expected Result:**
---
`;

    const testCases = await generateAIResponse(prompt);

    res.json({ testCases });
  } catch (error) {
    console.error("Test Case generation error:", error.response?.data || error.message);
    res.status(500).json({
      error: "Failed to generate Test Cases",
      details: error.response?.data || error.message,
    });
  }
});

async function sendWhatsAppMessage(to, text) {
  await axios.post(
    `https://graph.facebook.com/v25.0/${PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: {
        body: text,
      },
    },
    {
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
    }
  );

  console.log("Reply sent successfully");
}

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

