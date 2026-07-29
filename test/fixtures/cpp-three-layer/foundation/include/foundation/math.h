#pragma once

#include <cmath>
#include <array>

namespace foundation {

/// A 3-component vector used for positions, directions, and scales.
struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;

    Vec3() = default;
    Vec3(float x, float y, float z);

    /// Returns the length (magnitude) of this vector.
    float length() const;

    /// Normalizes this vector in place and returns a reference.
    Vec3& normalize();

    /// Returns a normalized copy without modifying this vector.
    Vec3 normalized() const;

    /// Computes the dot product with another vector.
    float dot(const Vec3& other) const;

    /// Computes the cross product with another vector.
    Vec3 cross(const Vec3& other) const;

    /// Component-wise addition.
    Vec3 operator+(const Vec3& rhs) const;

    /// Component-wise subtraction.
    Vec3 operator-(const Vec3& rhs) const;

    /// Scalar multiplication.
    Vec3 operator*(float scalar) const;

    /// Linear interpolation between two vectors.
    static Vec3 lerp(const Vec3& a, const Vec3& b, float t);
};

/// A 4x4 transformation matrix stored in column-major order.
class Matrix4x4 {
public:
    Matrix4x4();

    /// Creates a translation matrix.
    static Matrix4x4 translation(const Vec3& offset);

    /// Creates a rotation matrix from Euler angles (radians).
    static Matrix4x4 rotation(const Vec3& eulerRadians);

    /// Creates a perspective projection matrix.
    static Matrix4x4 perspective(float fovY, float aspect, float near, float far);

    /// Multiplies this matrix by another (this * other).
    Matrix4x4 multiply(const Matrix4x4& other) const;

    /// Transforms a Vec3 point (w=1) by this matrix.
    Vec3 transformPoint(const Vec3& point) const;

    /// Transforms a Vec3 direction (w=0) by this matrix.
    Vec3 transformDirection(const Vec3& dir) const;

    /// Returns the identity matrix.
    static Matrix4x4 identity();

    /// Access element at row, col.
    float& at(int row, int col);
    float at(int row, int col) const;

private:
    std::array<float, 16> m_data{};
};

/// A quaternion for representing rotations without gimbal lock.
struct Quaternion {
    float w = 1.0f;
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;

    Quaternion() = default;
    Quaternion(float w, float x, float y, float z);

    /// Creates a quaternion from an axis-angle representation.
    static Quaternion fromAxisAngle(const Vec3& axis, float angleRadians);

    /// Multiplies two quaternions (combines rotations).
    Quaternion operator*(const Quaternion& rhs) const;

    /// Returns the conjugate (inverse for unit quaternions).
    Quaternion conjugate() const;

    /// Rotates a vector by this quaternion.
    Vec3 rotate(const Vec3& v) const;

    /// Spherical linear interpolation.
    static Quaternion slerp(const Quaternion& a, const Quaternion& b, float t);
};

} // namespace foundation
