#pragma once

#include <string>
#include <functional>
#include <mutex>

namespace foundation {

/// Log severity levels.
enum class LogLevel {
    Trace,
    Debug,
    Info,
    Warning,
    Error,
    Fatal
};

/// A thread-safe logger with configurable output sink.
/// Used across all layers for diagnostic output.
class Logger {
public:
    /// Returns the global singleton logger instance.
    static Logger& instance();

    /// Logs a message at the given level with a category tag.
    void log(LogLevel level, const std::string& category, const std::string& message);

    /// Convenience methods for each log level.
    void trace(const std::string& category, const std::string& msg);
    void debug(const std::string& category, const std::string& msg);
    void info(const std::string& category, const std::string& msg);
    void warn(const std::string& category, const std::string& msg);
    void error(const std::string& category, const std::string& msg);
    void fatal(const std::string& category, const std::string& msg);

    /// Sets the minimum level that will be output.
    void setLevel(LogLevel minLevel);

    /// Returns the current minimum log level.
    LogLevel level() const;

    /// Sets a custom output callback (replaces default stderr output).
    using Sink = std::function<void(LogLevel, const std::string&)>;
    void setSink(Sink sink);

    /// Formats a log entry into a human-readable string.
    static std::string formatEntry(LogLevel level, const std::string& category,
                                   const std::string& message);

private:
    Logger() = default;
    ~Logger() = default;
    Logger(const Logger&) = delete;
    Logger& operator=(const Logger&) = delete;

    LogLevel m_minLevel = LogLevel::Info;
    Sink m_sink;
    std::mutex m_mutex;
};

/// Macro-style helper for logging with file/line context.
#define FOUNDATION_LOG_INFO(cat, msg) \
    ::foundation::Logger::instance().info(cat, msg)

#define FOUNDATION_LOG_ERROR(cat, msg) \
    ::foundation::Logger::instance().error(cat, msg)

} // namespace foundation
