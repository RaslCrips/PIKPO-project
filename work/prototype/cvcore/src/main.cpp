// cvcore — CV-ядро приложения «Опорные точки».
// Скелет Фазы 1: line-delimited JSON по stdin/stdout.
// Команды: ping, calibrate, compile (заглушка, реальная геометрия — Фаза 2).

#include <opencv2/opencv.hpp>
#include <nlohmann/json.hpp>

#include <chrono>
#include <iostream>
#include <string>
#include <vector>

using nlohmann::json;

static const char* CORE_VERSION = "0.1.0";

static json ok() {
    json r;
    r["status"] = "ok";
    r["core_version"] = CORE_VERSION;
    r["opencv"] = CV_VERSION;
    return r;
}

static json error(const std::string& code, const std::string& message) {
    json r;
    r["status"] = "error";
    r["code"] = code;
    r["message"] = message;
    r["core_version"] = CORE_VERSION;
    return r;
}

// ---- ping ---------------------------------------------------------------
static json handlePing(const json& /*req*/) {
    json r = ok();
    r["pong"] = true;
    return r;
}

// ---- calibrate ----------------------------------------------------------
// Приблизительные внутренние параметры камеры. Фаза 1: эвристика.
// Если заданы focal_mm и sensor_width_mm — пересчёт в пиксели, иначе эвристика.
static json handleCalibrate(const json& req) {
    double width = req.value("width", 0.0);
    double height = req.value("height", 0.0);
    if (width <= 0 || height <= 0) {
        return error("INVALID_REQUEST", "calibrate: width/height must be > 0");
    }

    double fx, fy;
    if (req.contains("focal_mm") && req.contains("sensor_width_mm") &&
        req["sensor_width_mm"].get<double>() > 0) {
        double focal_mm = req["focal_mm"].get<double>();
        double sensor_w = req["sensor_width_mm"].get<double>();
        fx = focal_mm / sensor_w * width;
        fy = fx;
    } else {
        // грубая оценка: фокус ~ 0.9 от большей стороны кадра
        fx = std::max(width, height) * 0.9;
        fy = fx;
    }
    double cx = width / 2.0;
    double cy = height / 2.0;

    json r = ok();
    r["camera"] = {
        {"fx", fx}, {"fy", fy}, {"cx", cx}, {"cy", cy},
        {"width", width}, {"height", height}
    };
    r["K"] = {fx, 0.0, cx, 0.0, fy, cy, 0.0, 0.0, 1.0};
    r["note"] = "phase1 heuristic; exact calibration in phase 2";
    return r;
}

// ---- compile ------------------------------------------------------------
// Фаза 1: контракт и структура ответа. Реальная геометрия — Фаза 2.
static json handleCompile(const json& req) {
    auto t0 = std::chrono::steady_clock::now();

    const json& photos = req.contains("photos") ? req["photos"] : json::array();
    const json& points = req.contains("points") ? req["points"] : json::array();

    json unsolved = json::array();
    for (const auto& ph : photos) {
        json u;
        u["photo_id"] = ph.value("photo_id", std::string(""));
        u["reason"] = "not_implemented";
        u["suggest"] = "phase 1 stub; real PnP/triangulation in phase 2";
        unsolved.push_back(u);
    }

    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::steady_clock::now() - t0).count();

    json r = ok();
    r["note"] = "phase1 stub: geometry not computed yet";
    r["poses"] = json::array();
    r["points3d"] = json::array();
    r["unsolved"] = unsolved;
    r["stats"] = {
        {"input_photos", photos.size()},
        {"input_points", points.size()},
        {"solved", 0},
        {"total", photos.size()},
        {"elapsed_ms", ms}
    };
    return r;
}

// ---- dispatch -----------------------------------------------------------
static json dispatch(const json& req) {
    if (!req.contains("cmd") || !req["cmd"].is_string()) {
        return error("INVALID_REQUEST", "missing string field 'cmd'");
    }
    const std::string cmd = req["cmd"].get<std::string>();
    if (cmd == "ping")      return handlePing(req);
    if (cmd == "calibrate") return handleCalibrate(req);
    if (cmd == "compile")   return handleCompile(req);
    return error("UNKNOWN_COMMAND", "unknown cmd: " + cmd);
}

int main() {
    std::ios::sync_with_stdio(false);
    std::cerr << "[cvcore] started, OpenCV " << CV_VERSION << "\n";

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;

        json response;
        try {
            json req = json::parse(line);
            response = dispatch(req);
        } catch (const json::exception& e) {
            response = error("INVALID_JSON", e.what());
        } catch (const std::exception& e) {
            response = error("INTERNAL_ERROR", e.what());
        } catch (...) {
            response = error("INTERNAL_ERROR", "unknown exception");
        }

        std::cout << response.dump() << "\n";
        std::cout.flush();
    }

    std::cerr << "[cvcore] stdin closed, exiting\n";
    return 0;
}
