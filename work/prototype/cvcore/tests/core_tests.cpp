// Модульные тесты CV-ядра. Компилируются с CVCORE_NO_MAIN и включают
// реализацию из src/main.cpp, чтобы проверить статические функции напрямую.
#define CVCORE_NO_MAIN
#include "../src/main.cpp"

#include <cmath>
#include <iostream>

static int g_fail = 0;

static void check(bool cond, const char* what, int line) {
    if (cond) {
        std::cout << "PASS: " << what << "\n";
    } else {
        std::cerr << "FAIL: " << what << " (line " << line << ")\n";
        g_fail++;
    }
}
#define CHECK(cond) check((cond), #cond, __LINE__)

static bool approx(double a, double b, double eps = 1e-9) {
    return std::fabs(a - b) <= eps;
}

static cv::Mat makeK(double f, double cx, double cy) {
    return (cv::Mat_<double>(3, 3) << f, 0, cx, 0, f, cy, 0, 0, 1);
}

static cv::Point2d projectPoint(const cv::Mat& K, const cv::Mat& R,
                                const cv::Mat& t, const cv::Point3d& X) {
    cv::Mat Xw = (cv::Mat_<double>(3, 1) << X.x, X.y, X.z);
    cv::Mat c = K * (R * Xw + t);
    return cv::Point2d(c.at<double>(0, 0) / c.at<double>(2, 0),
                       c.at<double>(1, 0) / c.at<double>(2, 0));
}

int main() {
    // 1. cameraMatrix берёт focal_px
    {
        json j = {{"width", 4000}, {"height", 3000}, {"focal_px", 800.0},
                  {"cx", 2000.0}, {"cy", 1500.0}};
        cv::Mat K = cameraMatrix(j);
        CHECK(approx(K.at<double>(0, 0), 800.0));
        CHECK(approx(K.at<double>(0, 2), 2000.0));
    }

    // 2. cameraMatrix пересчитывает focal_mm/sensor_width в пиксели
    {
        json j = {{"width", 4000}, {"height", 3000},
                  {"focal_mm", 35.0}, {"sensor_width_mm", 70.0}};
        cv::Mat K = cameraMatrix(j);
        CHECK(approx(K.at<double>(0, 0), 35.0 / 70.0 * 4000.0, 1e-6));
    }

    // 3. cameraMatrix эвристика по умолчанию
    {
        json j = {{"width", 1000}, {"height", 500}};
        cv::Mat K = cameraMatrix(j);
        CHECK(approx(K.at<double>(0, 0), 900.0));  // 0.9 * max(w,h)
    }

    // 4. Триангуляция восстанавливает известную 3D-точку
    {
        cv::Mat I = cv::Mat::eye(3, 3, CV_64F);
        cv::Mat z = cv::Mat::zeros(3, 1, CV_64F);
        cv::Mat R2 = I.clone();
        cv::Mat t2 = (cv::Mat_<double>(3, 1) << -1.0, 0.0, 0.0);
        cv::Mat K = makeK(800, 500, 375);
        cv::Mat P1 = projMatrix(K, I, z);
        cv::Mat P2 = projMatrix(K, R2, t2);

        cv::Point3d X(0.1, 0.05, 4.0);
        cv::Point2d a = projectPoint(K, I, z, X);
        cv::Point2d b = projectPoint(K, R2, t2, X);

        cv::Point3d Xr;
        bool ok = triangulateTwo(P1, P2, I, z, R2, t2, a, b, Xr);
        CHECK(ok);
        CHECK(approx(Xr.x, X.x, 1e-4) && approx(Xr.y, X.y, 1e-4) && approx(Xr.z, X.z, 1e-4));
    }

    // 5. Триангуляция отвергает точку за камерой (отрицательная глубина)
    {
        cv::Mat I = cv::Mat::eye(3, 3, CV_64F);
        cv::Mat z = cv::Mat::zeros(3, 1, CV_64F);
        cv::Mat R2 = I.clone();
        cv::Mat t2 = (cv::Mat_<double>(3, 1) << -1.0, 0.0, 0.0);
        cv::Mat K = makeK(800, 500, 375);
        cv::Mat P1 = projMatrix(K, I, z);
        cv::Mat P2 = projMatrix(K, R2, t2);

        cv::Point3d Xbehind(0.0, 0.0, -4.0);  // за первой камерой
        cv::Point2d a = projectPoint(K, I, z, Xbehind);
        cv::Point2d b = projectPoint(K, R2, t2, Xbehind);
        cv::Point3d Xr;
        CHECK(!triangulateTwo(P1, P2, I, z, R2, t2, a, b, Xr));
    }

    // 6. quatFromMat -> poseFromJson восстанавливают ту же R
    {
        cv::Mat R = (cv::Mat_<double>(3, 3) << 0, -1, 0, 1, 0, 0, 0, 0, 1);  // поворот на 90° по Z
        json q = quatFromMat(R);
        json pp;
        pp["rotation"] = q;
        pp["translation"] = {0.0, 0.0, 0.0};
        cv::Mat R2, t2;
        bool ok = poseFromJson(pp, R2, t2);
        CHECK(ok);
        double diff = 0.0;
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
                diff += std::fabs(R.at<double>(i, j) - R2.at<double>(i, j));
        CHECK(diff < 1e-6);
    }

    // 7. projMatrix: размер 3x4 и последний столбец = K*t
    {
        cv::Mat K = makeK(800, 500, 375);
        cv::Mat I = cv::Mat::eye(3, 3, CV_64F);
        cv::Mat t = (cv::Mat_<double>(3, 1) << 1.0, 2.0, 3.0);
        cv::Mat P = projMatrix(K, I, t);
        cv::Mat Kt = K * t;
        CHECK(P.rows == 3 && P.cols == 4);
        bool sameCol = true;
        for (int i = 0; i < 3; i++)
            if (!approx(P.at<double>(i, 3), Kt.at<double>(i, 0), 1e-9)) sameCol = false;
        CHECK(sameCol);
    }

    // 8. poseFromJson отвергает некорректный кватернион/перенос
    {
        json pp;
        pp["rotation"] = {1.0, 0.0, 0.0};      // должно быть 4
        pp["translation"] = {0.0, 0.0, 0.0};
        cv::Mat R, t;
        CHECK(!poseFromJson(pp, R, t));
    }

    if (g_fail == 0) {
        std::cout << "ALL UNIT TESTS PASSED\n";
        return 0;
    }
    std::cout << g_fail << " UNIT TEST(S) FAILED\n";
    return 1;
}
