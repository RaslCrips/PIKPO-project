// cvcore вЂ” CV-СЏРґСЂРѕ РїСЂРёР»РѕР¶РµРЅРёСЏ В«РћРїРѕСЂРЅС‹Рµ С‚РѕС‡РєРёВ».
// Line-delimited JSON РїРѕ stdin/stdout.
//
// РљРѕРјР°РЅРґС‹:
//   ping       вЂ” РїСЂРѕРІРµСЂРёС‚СЊ СЃРІСЏР·СЊ
//   calibrate  вЂ” РІРЅСѓС‚СЂРµРЅРЅРёРµ РїР°СЂР°РјРµС‚СЂС‹ РєР°РјРµСЂС‹
//   compile    вЂ” РёРЅРєСЂРµРјРµРЅС‚Р°Р»СЊРЅС‹Р№ SfM: essential-РїР°СЂР° -> С‚СЂРёР°РЅРіСѓР»СЏС†РёСЏ ->
//                solvePnPRansac -> РѕС€РёР±РєР° СЂРµРїСЂРѕРµРєС†РёРё. Р РµР°Р»СЊРЅР°СЏ РіРµРѕРјРµС‚СЂРёСЏ (Р¤Р°Р·Р° 2).

#include <opencv2/opencv.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

using nlohmann::json;

static const char* CORE_VERSION = "0.2.0";

// ---------------------------------------------------------------------------
//  СЃР»СѓР¶РµР±РЅРѕРµ
// ---------------------------------------------------------------------------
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

static cv::Mat cameraMatrix(const json& ph) {
    double w = ph.value("width", 0.0);
    double h = ph.value("height", 0.0);
    if (w <= 0 || h <= 0) { w = 1000.0; h = 750.0; }

    double fx;
    if (ph.contains("focal_px") && ph["focal_px"].is_number() &&
        ph["focal_px"].get<double>() > 0) {
        fx = ph["focal_px"].get<double>();
    } else if (ph.contains("focal_mm") && ph.contains("sensor_width_mm") &&
               ph["sensor_width_mm"].get<double>() > 0) {
        fx = ph["focal_mm"].get<double>() / ph["sensor_width_mm"].get<double>() * w;
    } else {
        fx = std::max(w, h) * 0.9;
    }

    double cx = ph.contains("cx") ? ph["cx"].get<double>() : w / 2.0;
    double cy = ph.contains("cy") ? ph["cy"].get<double>() : h / 2.0;

    return (cv::Mat_<double>(3, 3) << fx, 0, cx, 0, fx, cy, 0, 0, 1);
}

static json quatFromMat(const cv::Mat& R) {
    double m00 = R.at<double>(0,0), m01 = R.at<double>(0,1), m02 = R.at<double>(0,2);
    double m10 = R.at<double>(1,0), m11 = R.at<double>(1,1), m12 = R.at<double>(1,2);
    double m20 = R.at<double>(2,0), m21 = R.at<double>(2,1), m22 = R.at<double>(2,2);
    double tr = m00 + m11 + m22;
    double x, y, z, w;
    if (tr > 0) {
        double s = std::sqrt(tr + 1.0) * 2.0;
        w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
    } else if (m00 > m11 && m00 > m22) {
        double s = std::sqrt(1.0 + m00 - m11 - m22) * 2.0;
        w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
    } else if (m11 > m22) {
        double s = std::sqrt(1.0 + m11 - m00 - m22) * 2.0;
        w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
    } else {
        double s = std::sqrt(1.0 + m22 - m00 - m11) * 2.0;
        w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
    }
    return json::array({x, y, z, w});
}

// Р’РѕСЃСЃС‚Р°РЅРѕРІРёС‚СЊ R,t РёР· РєРІР°РЅС‚РµСЂРёРѕРЅР° Рё РїРµСЂРµРЅРѕСЃР° (РґР»СЏ warm-start).
static bool poseFromJson(const json& pp, cv::Mat& R, cv::Mat& t) {
    if (!pp.contains("rotation") || !pp.contains("translation")) return false;
    const json& q = pp["rotation"];
    const json& tr = pp["translation"];
    if (!q.is_array() || q.size() != 4 || !tr.is_array() || tr.size() != 3) return false;
    double x = q[0].get<double>(), y = q[1].get<double>(), z = q[2].get<double>(), w = q[3].get<double>();
    double n = std::sqrt(x*x + y*y + z*z + w*w);
    if (n < 1e-9) return false;
    x /= n; y /= n; z /= n; w /= n;
    R = (cv::Mat_<double>(3, 3) <<
        1 - 2*(y*y + z*z), 2*(x*y - z*w),     2*(x*z + y*w),
        2*(x*y + z*w),     1 - 2*(x*x + z*z), 2*(y*z - x*w),
        2*(x*z - y*w),     2*(y*z + x*w),     1 - 2*(x*x + y*y));
    t = (cv::Mat_<double>(3, 1) << tr[0].get<double>(), tr[1].get<double>(), tr[2].get<double>());
    return true;
}

static cv::Mat projMatrix(const cv::Mat& K, const cv::Mat& R, const cv::Mat& t) {
    cv::Mat Rt(3, 4, CV_64F);
    R.copyTo(Rt(cv::Rect(0, 0, 3, 3)));
    t.copyTo(Rt(cv::Rect(3, 0, 1, 3)));
    return K * Rt;
}

// РўСЂРёР°РЅРіСѓР»СЏС†РёСЏ РѕРґРЅРѕР№ С‚РѕС‡РєРё РїРѕ РґРІСѓРј РєР°РјРµСЂР°Рј + РїСЂРѕРІРµСЂРєР° РїРѕР»РѕР¶РёС‚РµР»СЊРЅРѕР№ РіР»СѓР±РёРЅС‹.
static bool triangulateTwo(const cv::Mat& P1, const cv::Mat& P2,
                           const cv::Mat& R1, const cv::Mat& t1,
                           const cv::Mat& R2, const cv::Mat& t2,
                           const cv::Point2d& a, const cv::Point2d& b,
                           cv::Point3d& X) {
    cv::Mat pa(2, 1, CV_64F), pb(2, 1, CV_64F);
    pa.at<double>(0, 0) = a.x; pa.at<double>(1, 0) = a.y;
    pb.at<double>(0, 0) = b.x; pb.at<double>(1, 0) = b.y;

    cv::Mat X4;
    cv::triangulatePoints(P1, P2, pa, pb, X4);
    double w = X4.at<double>(3, 0);
    if (std::abs(w) < 1e-9) return false;
    double x = X4.at<double>(0, 0) / w;
    double y = X4.at<double>(1, 0) / w;
    double z = X4.at<double>(2, 0) / w;

    cv::Mat Xw = (cv::Mat_<double>(3, 1) << x, y, z);
    cv::Mat c1 = R1 * Xw + t1;
    cv::Mat c2 = R2 * Xw + t2;
    if (c1.at<double>(2, 0) <= 0 || c2.at<double>(2, 0) <= 0) return false;

    X = cv::Point3d(x, y, z);
    return true;
}

// ---------------------------------------------------------------------------
//  РґР°РЅРЅС‹Рµ СЃС†РµРЅС‹
// ---------------------------------------------------------------------------
struct Photo {
    std::string id;
    cv::Mat K;
    int w = 0, h = 0;
};
struct Obs {
    int photoIdx = -1;
    cv::Point2d pt;
};
struct Pose {
    cv::Mat R, t;
};

// ---------------------------------------------------------------------------
//  ping / calibrate
// ---------------------------------------------------------------------------
static json handlePing(const json&) {
    json r = ok();
    r["pong"] = true;
    return r;
}

static json handleCalibrate(const json& req) {
    double width = req.value("width", 0.0);
    double height = req.value("height", 0.0);
    if (width <= 0 || height <= 0)
        return error("INVALID_REQUEST", "calibrate: width/height must be > 0");

    cv::Mat K = cameraMatrix(req);
    json r = ok();
    r["camera"] = {
        {"fx", K.at<double>(0,0)}, {"fy", K.at<double>(1,1)},
        {"cx", K.at<double>(0,2)}, {"cy", K.at<double>(1,2)},
        {"width", width}, {"height", height}
    };
    r["K"] = {K.at<double>(0,0), K.at<double>(0,1), K.at<double>(0,2),
              K.at<double>(1,0), K.at<double>(1,1), K.at<double>(1,2),
              K.at<double>(2,0), K.at<double>(2,1), K.at<double>(2,2)};
    r["note"] = "intrinsics: focal_px / focal_mm+sensor / heuristic";
    return r;
}

// ---------------------------------------------------------------------------
//  compile вЂ” РёРЅРєСЂРµРјРµРЅС‚Р°Р»СЊРЅС‹Р№ SfM
// ---------------------------------------------------------------------------
static json handleCompile(const json& req) {
    auto t0 = std::chrono::steady_clock::now();

    const json& jphotos = req.contains("photos") ? req["photos"] : json::array();
    const json& jpoints = req.contains("points") ? req["points"] : json::array();

    double thr = 3.0;
    int minInl = 6;
    if (req.contains("config")) {
        thr = req["config"].value("ransac_threshold_px", 3.0);
        minInl = req["config"].value("min_inliers", 6);
    }
    if (minInl < 4) minInl = 4;

    // --- С„РѕС‚Рѕ ---
    std::vector<Photo> photos;
    std::map<std::string, int> id2idx;
    for (const auto& jp : jphotos) {
        Photo p;
        p.id = jp.value("photo_id", std::string(""));
        p.w = jp.value("width", 0);
        p.h = jp.value("height", 0);
        p.K = cameraMatrix(jp);
        id2idx[p.id] = static_cast<int>(photos.size());
        photos.push_back(p);
    }
    const int n = static_cast<int>(photos.size());

    // --- РЅР°Р±Р»СЋРґРµРЅРёСЏ РїРѕ С‚РѕС‡РєР°Рј ---
    std::map<std::string, std::vector<Obs>> obs;
    for (const auto& jpt : jpoints) {
        std::string pid = jpt.value("point_id", std::string(""));
        if (!jpt.contains("observations")) continue;
        std::vector<Obs> list;
        std::set<int> used;
        for (const auto& o : jpt["observations"]) {
            auto it = id2idx.find(o.value("photo_id", std::string("")));
            if (it == id2idx.end()) continue;
            if (used.count(it->second)) continue;   // РѕРґРЅР° С‚РѕС‡РєР° вЂ” РѕРґРёРЅ СЂР°Р· РЅР° С„РѕС‚Рѕ
            used.insert(it->second);
            Obs ob;
            ob.photoIdx = it->second;
            ob.pt = cv::Point2d(o.value("x", 0.0), o.value("y", 0.0));
            list.push_back(ob);
        }
        obs[pid] = list;
    }

    std::vector<int> obsCount(n, 0);
    for (const auto& kv : obs)
        for (const auto& o : kv.second) obsCount[o.photoIdx]++;

    // --- РїРѕРёСЃРє РЅР°С‡Р°Р»СЊРЅРѕР№ РїР°СЂС‹ ---
    std::map<std::pair<int, int>, int> shared;
    for (const auto& kv : obs) {
        const auto& L = kv.second;
        for (size_t a = 0; a < L.size(); ++a)
            for (size_t b = a + 1; b < L.size(); ++b) {
                int i = std::min(L[a].photoIdx, L[b].photoIdx);
                int j = std::max(L[a].photoIdx, L[b].photoIdx);
                if (i != j) shared[{i, j}]++;
            }
    }
    std::vector<std::pair<int, int>> cands;
    for (const auto& kv : shared)
        if (kv.second >= 6) cands.push_back(kv.first);
    std::sort(cands.begin(), cands.end(), [&](const std::pair<int,int>& x, const std::pair<int,int>& y) {
        return shared[x] > shared[y];
    });

    std::map<int, Pose> pose;
    std::map<std::string, cv::Point3d> points3D;
    bool initialized = false;

    // warm-start: РµСЃР»Рё РїРµСЂРµРґР°РЅС‹ РїСЂРµРґС‹РґСѓС‰РёРµ РїРѕР·С‹ вЂ” РёСЃРїРѕР»СЊР·СѓРµРј РєР°Рє РЅР°С‡Р°Р»СЊРЅРѕРµ РїСЂРёР±Р»РёР¶РµРЅРёРµ
    if (req.contains("previous_poses") && req["previous_poses"].is_array()) {
        for (const auto& pp : req["previous_poses"]) {
            auto it = id2idx.find(pp.value("photo_id", std::string("")));
            if (it == id2idx.end()) continue;
            cv::Mat R, t;
            if (poseFromJson(pp, R, t)) {
                pose[it->second] = Pose{R, t};
                initialized = true;
            }
        }
    }

    if (!initialized && n >= 2) {
        cv::Mat I = cv::Mat::eye(3, 3, CV_64F);
        cv::Mat zero = cv::Mat::zeros(3, 1, CV_64F);
        for (const auto& c : cands) {
            std::vector<cv::Point2d> p1, p2;
            std::vector<std::string> pids;
            for (const auto& kv : obs) {
                bool has1 = false, has2 = false;
                cv::Point2d a, b;
                for (const auto& o : kv.second) {
                    if (o.photoIdx == c.first)  { has1 = true; a = o.pt; }
                    if (o.photoIdx == c.second) { has2 = true; b = o.pt; }
                }
                if (has1 && has2) { p1.push_back(a); p2.push_back(b); pids.push_back(kv.first); }
            }
            if (p1.size() < 6) continue;

            cv::Mat E = cv::findEssentialMat(p1, p2, photos[c.first].K,
                                             cv::RANSAC, 0.999, thr, 2000);
            if (E.empty()) continue;

            cv::Mat R, t, mask;
            int inl = cv::recoverPose(E, p1, p2, photos[c.first].K, R, t, mask);
            if (inl < std::max(5, minInl)) continue;

            pose[c.first]  = { I.clone(), zero.clone() };
            pose[c.second] = { R.clone(), t.clone() };

            cv::Mat P1 = projMatrix(photos[c.first].K, I, zero);
            cv::Mat P2 = projMatrix(photos[c.second].K, R, t);
            for (size_t k = 0; k < p1.size(); ++k) {
                if (mask.at<uchar>(static_cast<int>(k)) == 0) continue;
                cv::Point3d X;
                if (triangulateTwo(P1, P2, I, zero, R, t, p1[k], p2[k], X))
                    points3D[pids[k]] = X;
            }
            initialized = true;
            break;
        }
    }

    // --- РґРѕ-С‚СЂРёР°РЅРіСѓР»СЏС†РёСЏ РІСЃРµС… С‚РѕС‡РµРє, РІРёРґРёРјС‹С… РІ >=2 СЂРµС€С‘РЅРЅС‹С… РєР°РјРµСЂР°С… ---
    auto triangulateNew = [&]() {
        for (const auto& kv : obs) {
            if (points3D.count(kv.first)) continue;
            std::vector<std::pair<int, cv::Point2d>> solvedObs;
            for (const auto& o : kv.second)
                if (pose.count(o.photoIdx)) solvedObs.push_back({o.photoIdx, o.pt});
            if (solvedObs.size() < 2) continue;

            bool done = false;
            for (size_t a = 0; a < solvedObs.size() && !done; ++a)
                for (size_t b = a + 1; b < solvedObs.size() && !done; ++b) {
                    int ia = solvedObs[a].first, ib = solvedObs[b].first;
                    cv::Mat P1 = projMatrix(photos[ia].K, pose[ia].R, pose[ia].t);
                    cv::Mat P2 = projMatrix(photos[ib].K, pose[ib].R, pose[ib].t);
                    cv::Point3d X;
                    if (triangulateTwo(P1, P2, pose[ia].R, pose[ia].t,
                                       pose[ib].R, pose[ib].t,
                                       solvedObs[a].second, solvedObs[b].second, X)) {
                        points3D[kv.first] = X;
                        done = true;
                    }
                }
        }
    };

    if (initialized) triangulateNew();

    // --- РёРЅРєСЂРµРјРµРЅС‚Р°Р»СЊРЅРѕРµ СЂРµС€РµРЅРёРµ РїРѕР· С‡РµСЂРµР· PnP ---
    std::set<int> failed;
    if (initialized) {
        bool progress = true;
        while (progress) {
            progress = false;

            int best = -1, bestCount = 0;
            for (int p = 0; p < n; ++p) {
                if (pose.count(p) || failed.count(p)) continue;
                int cnt = 0;
                for (const auto& kv : obs) {
                    if (!points3D.count(kv.first)) continue;
                    for (const auto& o : kv.second)
                        if (o.photoIdx == p) { cnt++; break; }
                }
                if (cnt > bestCount) { bestCount = cnt; best = p; }
            }
            if (best < 0 || bestCount < 6) break;

            std::vector<cv::Point3f> obj;
            std::vector<cv::Point2f> img;
            for (const auto& kv : obs) {
                auto it = points3D.find(kv.first);
                if (it == points3D.end()) continue;
                for (const auto& o : kv.second)
                    if (o.photoIdx == best) {
                        obj.push_back(cv::Point3f(static_cast<float>(it->second.x),
                                                  static_cast<float>(it->second.y),
                                                  static_cast<float>(it->second.z)));
                        img.push_back(cv::Point2f(static_cast<float>(o.pt.x),
                                                  static_cast<float>(o.pt.y)));
                        break;
                    }
            }
            if (static_cast<int>(obj.size()) < 6) { failed.insert(best); continue; }

            cv::Mat rvec, tvec, inliers;
            bool okPnp = cv::solvePnPRansac(obj, img, photos[best].K, cv::Mat(),
                                            rvec, tvec, false, 200, thr, 0.999, inliers);
            if (!okPnp || static_cast<int>(inliers.rows) < minInl) {
                failed.insert(best);
                continue;
            }

            cv::Mat R;
            cv::Rodrigues(rvec, R);
            pose[best] = { R.clone(), tvec.clone() };
            progress = true;
            triangulateNew();
        }
    }

    triangulateNew();

    // --- РѕС€РёР±РєР° СЂРµРїСЂРѕРµРєС†РёРё Рё СЂРµР·СѓР»СЊС‚Р°С‚ РїРѕ РєР°РјРµСЂР°Рј ---
    json posesArr = json::array();
    for (const auto& kv : pose) {
        int idx = kv.first;
        const cv::Mat& R = kv.second.R;
        const cv::Mat& t = kv.second.t;

        std::vector<cv::Point3f> obj;
        std::vector<cv::Point2f> obsPts;
        for (const auto& pk : obs) {
            auto it = points3D.find(pk.first);
            if (it == points3D.end()) continue;
            for (const auto& o : pk.second)
                if (o.photoIdx == idx) {
                    obj.push_back(cv::Point3f(static_cast<float>(it->second.x),
                                              static_cast<float>(it->second.y),
                                              static_cast<float>(it->second.z)));
                    obsPts.push_back(cv::Point2f(static_cast<float>(o.pt.x),
                                                 static_cast<float>(o.pt.y)));
                    break;
                }
        }

        double err = 0.0;
        cv::Mat rvec;
        cv::Rodrigues(R, rvec);
        if (!obj.empty()) {
            std::vector<cv::Point2f> proj;
            cv::projectPoints(obj, rvec, t, photos[idx].K, cv::Mat(), proj);
            for (size_t k = 0; k < proj.size(); ++k) {
                double dx = proj[k].x - obsPts[k].x;
                double dy = proj[k].y - obsPts[k].y;
                err += std::sqrt(dx * dx + dy * dy);
            }
            err /= static_cast<double>(proj.size());
        }

        // РїРѕР»РѕР¶РµРЅРёРµ С†РµРЅС‚СЂР° РєР°РјРµСЂС‹ Рё РЅР°РїСЂР°РІР»РµРЅРёРµ РІР·РіР»СЏРґР° РІ РјРёСЂРѕРІС‹С… РєРѕРѕСЂРґРёРЅР°С‚Р°С…
        cv::Mat Rt = R.t();
        cv::Mat tmp = Rt * t;
        cv::Mat e3 = (cv::Mat_<double>(3, 1) << 0, 0, 1);
        cv::Mat fwd = Rt * e3;

        json pj;
        pj["photo_id"] = photos[idx].id;
        pj["solved"] = true;
        pj["rotation"] = quatFromMat(R);
        pj["translation"] = { t.at<double>(0,0), t.at<double>(1,0), t.at<double>(2,0) };
        pj["position"] = { -tmp.at<double>(0,0), -tmp.at<double>(1,0), -tmp.at<double>(2,0) };
        pj["forward"] = { fwd.at<double>(0,0), fwd.at<double>(1,0), fwd.at<double>(2,0) };
        pj["inliers"] = static_cast<int>(obj.size());
        pj["reproj_error_px"] = err;
        posesArr.push_back(pj);
    }

    // --- С‚РѕС‡РєРё ---
    json ptsArr = json::array();
    for (const auto& kv : points3D) {
        json pj;
        pj["point_id"] = kv.first;
        pj["x"] = kv.second.x;
        pj["y"] = kv.second.y;
        pj["z"] = kv.second.z;
        ptsArr.push_back(pj);
    }

    // --- РЅРµСЂРµС€С‘РЅРЅС‹Рµ С„РѕС‚Рѕ + РїСЂРёС‡РёРЅР° ---
    json unsolved = json::array();
    for (int p = 0; p < n; ++p) {
        if (pose.count(p)) continue;
        int e3d = 0;
        for (const auto& kv : obs) {
            if (!points3D.count(kv.first)) continue;
            for (const auto& o : kv.second)
                if (o.photoIdx == p) { e3d++; break; }
        }
        std::string reason, suggest;
        if (!initialized) {
            reason = "initialization_failed";
            suggest = "РќСѓР¶РЅРѕ >=6 С‚РѕС‡РµРє, РѕР±С‰РёС… РґР»СЏ РїР°СЂС‹ СЃРЅРёРјРєРѕРІ СЃ Р·Р°РјРµС‚РЅС‹Рј РїР°СЂР°Р»Р»Р°РєСЃРѕРј";
        } else if (obsCount[p] < 6) {
            reason = "not_enough_observations";
            suggest = "РћС‚РјРµС‚СЊС‚Рµ РЅР° СЃРЅРёРјРєРµ С…РѕС‚СЏ Р±С‹ 6 С‚РѕС‡РµРє";
        } else if (e3d < 6) {
            reason = "insufficient_shared_points";
            suggest = "Р”РѕР±Р°РІСЊС‚Рµ С‚РѕС‡РєРё, СѓР¶Рµ СЂР°Р·РјРµС‡РµРЅРЅС‹Рµ РЅР° СЂРµС€С‘РЅРЅС‹С… СЃРЅРёРјРєР°С…";
        } else {
            reason = "pnp_failed";
            suggest = "РўРѕС‡РєРё РїСЂРѕС‚РёРІРѕСЂРµС‡РёРІС‹ РёР»Рё РІС‹СЂРѕР¶РґРµРЅС‹ вЂ” РїСЂРѕРІРµСЂСЊС‚Рµ СЂР°Р·РјРµС‚РєСѓ";
        }
        json u;
        u["photo_id"] = photos[p].id;
        u["reason"] = reason;
        u["suggest"] = suggest;
        unsolved.push_back(u);
    }

    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::steady_clock::now() - t0).count();

    json r = ok();
    r["poses"] = posesArr;
    r["points3d"] = ptsArr;
    r["unsolved"] = unsolved;
    r["stats"] = {
        {"input_photos", n},
        {"input_points", static_cast<int>(obs.size())},
        {"solved", static_cast<int>(pose.size())},
        {"total", n},
        {"points3d", static_cast<int>(points3D.size())},
        {"elapsed_ms", ms}
    };
    return r;
}

// ---------------------------------------------------------------------------
static json dispatch(const json& req) {
    if (!req.contains("cmd") || !req["cmd"].is_string())
        return error("INVALID_REQUEST", "missing string field 'cmd'");
    const std::string cmd = req["cmd"].get<std::string>();
    if (cmd == "ping")      return handlePing(req);
    if (cmd == "calibrate") return handleCalibrate(req);
    if (cmd == "compile")   return handleCompile(req);
    return error("UNKNOWN_COMMAND", "unknown cmd: " + cmd);
}

#ifndef CVCORE_NO_MAIN
int main() {
    std::ios::sync_with_stdio(false);
    std::cerr << "[cvcore] started " << CORE_VERSION << ", OpenCV " << CV_VERSION << "\n";

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        json response;
        try {
            response = dispatch(json::parse(line));
        } catch (const json::exception& e) {
            response = error("INVALID_JSON", e.what());
        } catch (const cv::Exception& e) {
            response = error("OPENCV_ERROR", e.what());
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
#endif
