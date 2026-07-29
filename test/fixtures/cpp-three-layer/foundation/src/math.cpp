#include "foundation/math.h"
#include <cmath>
#include <stdexcept>

namespace foundation {

// --- Vec3 ---

Vec3::Vec3(float x, float y, float z) : x(x), y(y), z(z) {}

float Vec3::length() const {
    return std::sqrt(x * x + y * y + z * z);
}

Vec3& Vec3::normalize() {
    float len = length();
    if (len > 1e-8f) {
        float inv = 1.0f / len;
        x *= inv;
        y *= inv;
        z *= inv;
    }
    return *this;
}

Vec3 Vec3::normalized() const {
    Vec3 copy = *this;
    copy.normalize();
    return copy;
}

float Vec3::dot(const Vec3& other) const {
    return x * other.x + y * other.y + z * other.z;
}

Vec3 Vec3::cross(const Vec3& other) const {
    return Vec3(
        y * other.z - z * other.y,
        z * other.x - x * other.z,
        x * other.y - y * other.x
    );
}

Vec3 Vec3::operator+(const Vec3& rhs) const {
    return Vec3(x + rhs.x, y + rhs.y, z + rhs.z);
}

Vec3 Vec3::operator-(const Vec3& rhs) const {
    return Vec3(x - rhs.x, y - rhs.y, z - rhs.z);
}

Vec3 Vec3::operator*(float scalar) const {
    return Vec3(x * scalar, y * scalar, z * scalar);
}

Vec3 Vec3::lerp(const Vec3& a, const Vec3& b, float t) {
    return a + (b - a) * t;
}

// --- Matrix4x4 ---

Matrix4x4::Matrix4x4() {
    m_data.fill(0.0f);
    m_data[0] = m_data[5] = m_data[10] = m_data[15] = 1.0f;
}

Matrix4x4 Matrix4x4::identity() {
    return Matrix4x4();
}

Matrix4x4 Matrix4x4::translation(const Vec3& offset) {
    Matrix4x4 m;
    m.at(0, 3) = offset.x;
    m.at(1, 3) = offset.y;
    m.at(2, 3) = offset.z;
    return m;
}

Matrix4x4 Matrix4x4::rotation(const Vec3& euler) {
    float cx = std::cos(euler.x), sx = std::sin(euler.x);
    float cy = std::cos(euler.y), sy = std::sin(euler.y);
    float cz = std::cos(euler.z), sz = std::sin(euler.z);
    Matrix4x4 m;
    m.at(0, 0) = cy * cz;
    m.at(0, 1) = -cy * sz;
    m.at(0, 2) = sy;
    m.at(1, 0) = sx * sy * cz + cx * sz;
    m.at(1, 1) = -sx * sy * sz + cx * cz;
    m.at(1, 2) = -sx * cy;
    m.at(2, 0) = -cx * sy * cz + sx * sz;
    m.at(2, 1) = cx * sy * sz + sx * cz;
    m.at(2, 2) = cx * cy;
    return m;
}

Matrix4x4 Matrix4x4::perspective(float fovY, float aspect, float near, float far) {
    float tanHalf = std::tan(fovY * 0.5f);
    Matrix4x4 m;
    m.m_data.fill(0.0f);
    m.at(0, 0) = 1.0f / (aspect * tanHalf);
    m.at(1, 1) = 1.0f / tanHalf;
    m.at(2, 2) = -(far + near) / (far - near);
    m.at(2, 3) = -(2.0f * far * near) / (far - near);
    m.at(3, 2) = -1.0f;
    return m;
}

Matrix4x4 Matrix4x4::multiply(const Matrix4x4& other) const {
    Matrix4x4 result;
    for (int row = 0; row < 4; ++row) {
        for (int col = 0; col < 4; ++col) {
            float sum = 0.0f;
            for (int k = 0; k < 4; ++k) {
                sum += at(row, k) * other.at(k, col);
            }
            result.at(row, col) = sum;
        }
    }
    return result;
}

Vec3 Matrix4x4::transformPoint(const Vec3& point) const {
    float px = at(0,0)*point.x + at(0,1)*point.y + at(0,2)*point.z + at(0,3);
    float py = at(1,0)*point.x + at(1,1)*point.y + at(1,2)*point.z + at(1,3);
    float pz = at(2,0)*point.x + at(2,1)*point.y + at(2,2)*point.z + at(2,3);
    float pw = at(3,0)*point.x + at(3,1)*point.y + at(3,2)*point.z + at(3,3);
    if (std::abs(pw) > 1e-8f) {
        float inv = 1.0f / pw;
        return Vec3(px * inv, py * inv, pz * inv);
    }
    return Vec3(px, py, pz);
}

Vec3 Matrix4x4::transformDirection(const Vec3& dir) const {
    return Vec3(
        at(0,0)*dir.x + at(0,1)*dir.y + at(0,2)*dir.z,
        at(1,0)*dir.x + at(1,1)*dir.y + at(1,2)*dir.z,
        at(2,0)*dir.x + at(2,1)*dir.y + at(2,2)*dir.z
    );
}

float& Matrix4x4::at(int row, int col) {
    return m_data[col * 4 + row];
}

float Matrix4x4::at(int row, int col) const {
    return m_data[col * 4 + row];
}

// --- Quaternion ---

Quaternion::Quaternion(float w, float x, float y, float z) : w(w), x(x), y(y), z(z) {}

Quaternion Quaternion::fromAxisAngle(const Vec3& axis, float angle) {
    Vec3 n = axis.normalized();
    float half = angle * 0.5f;
    float s = std::sin(half);
    return Quaternion(std::cos(half), n.x * s, n.y * s, n.z * s);
}

Quaternion Quaternion::operator*(const Quaternion& rhs) const {
    return Quaternion(
        w*rhs.w - x*rhs.x - y*rhs.y - z*rhs.z,
        w*rhs.x + x*rhs.w + y*rhs.z - z*rhs.y,
        w*rhs.y - x*rhs.z + y*rhs.w + z*rhs.x,
        w*rhs.z + x*rhs.y - y*rhs.x + z*rhs.w
    );
}

Quaternion Quaternion::conjugate() const {
    return Quaternion(w, -x, -y, -z);
}

Vec3 Quaternion::rotate(const Vec3& v) const {
    Quaternion p(0.0f, v.x, v.y, v.z);
    Quaternion result = (*this) * p * conjugate();
    return Vec3(result.x, result.y, result.z);
}

Quaternion Quaternion::slerp(const Quaternion& a, const Quaternion& b, float t) {
    float dot = a.w*b.w + a.x*b.x + a.y*b.y + a.z*b.z;
    Quaternion end = b;
    if (dot < 0.0f) {
        dot = -dot;
        end = Quaternion(-b.w, -b.x, -b.y, -b.z);
    }
    if (dot > 0.9995f) {
        return Quaternion(
            a.w + t*(end.w - a.w), a.x + t*(end.x - a.x),
            a.y + t*(end.y - a.y), a.z + t*(end.z - a.z));
    }
    float theta = std::acos(dot);
    float sinTheta = std::sin(theta);
    float wa = std::sin((1.0f - t) * theta) / sinTheta;
    float wb = std::sin(t * theta) / sinTheta;
    return Quaternion(
        wa*a.w + wb*end.w, wa*a.x + wb*end.x,
        wa*a.y + wb*end.y, wa*a.z + wb*end.z);
}

} // namespace foundation
