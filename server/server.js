require("dotenv").config();
const express = require("express");
const cors = require("cors");

const app = express();

const authRoutes = require("./routes/auth");
const uploadRoutes = require("./routes/upload");
const analyzeRoutes = require("./routes/analyze");
const dashboardRoutes = require("./routes/dashboard");
const anomalyRoutes = require("./routes/anomlies");
const heatmapRoutes = require("./routes/heatmap");

const { authenticate, authorize } = require("./middlewares/authMiddleware");

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`Server running on PORT: ${PORT}`);
})

app.use(cors({
  origin: function(origin, callback) {
    return callback(null, true);
  },
  credentials: true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api/auth", authRoutes);
// Everything except /api/auth needs a valid JWT.
app.use("/api/upload", authenticate, uploadRoutes);
app.use("/api/analyze", authenticate, analyzeRoutes);
app.use("/api/dashboard", authenticate, dashboardRoutes);
app.use("/api/anomalies", authenticate, anomalyRoutes);
app.use("/api/heatmap", authenticate, heatmapRoutes);
app.use("/api/vendors", authenticate, require("./routes/vendors"));

app.get("/", (req, res) => {
    res.json({ message: "VajraAI backend running..." });
});

