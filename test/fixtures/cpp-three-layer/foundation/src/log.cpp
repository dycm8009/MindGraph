#include "foundation/log.h"
#include <iostream>
#include <chrono>
#include <sstream>
#include <iomanip>

namespace foundation {

Logger& Logger::instance() {
    static Logger s_instance;
    return s_instance;
}

void Logger::log(LogLevel level, const std::string& category, const std::string& message) {
    if (level < m_minLevel) {
        return;
    }
    std::string formatted = formatEntry(level, category, message);
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_sink) {
        m_sink(level, formatted);
    } else {
        std::cerr << formatted << std::endl;
    }
}

void Logger::trace(const std::string& category, const std::string& msg) {
    log(LogLevel::Trace, category, msg);
}

void Logger::debug(const std::string& category, const std::string& msg) {
    log(LogLevel::Debug, category, msg);
}

void Logger::info(const std::string& category, const std::string& msg) {
    log(LogLevel::Info, category, msg);
}

void Logger::warn(const std::string& category, const std::string& msg) {
    log(LogLevel::Warning, category, msg);
}

void Logger::error(const std::string& category, const std::string& msg) {
    log(LogLevel::Error, category, msg);
}

void Logger::fatal(const std::string& category, const std::string& msg) {
    log(LogLevel::Fatal, category, msg);
}

void Logger::setLevel(LogLevel minLevel) {
    m_minLevel = minLevel;
}

LogLevel Logger::level() const {
    return m_minLevel;
}

void Logger::setSink(Sink sink) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_sink = std::move(sink);
}

std::string Logger::formatEntry(LogLevel level, const std::string& category,
                                const std::string& message) {
    static const char* levelNames[] = {
        "TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"
    };
    int idx = static_cast<int>(level);
    const char* levelStr = (idx >= 0 && idx < 6) ? levelNames[idx] : "UNKNOWN";

    auto now = std::chrono::system_clock::now();
    auto time = std::chrono::system_clock::to_time_t(now);
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        now.time_since_epoch()) % 1000;

    std::ostringstream oss;
    oss << std::put_time(std::localtime(&time), "%H:%M:%S")
        << '.' << std::setfill('0') << std::setw(3) << ms.count()
        << " [" << levelStr << "] "
        << "[" << category << "] "
        << message;
    return oss.str();
}

} // namespace foundation
