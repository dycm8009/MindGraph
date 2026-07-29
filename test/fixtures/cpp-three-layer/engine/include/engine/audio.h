#pragma once

#include "foundation/log.h"
#include <string>
#include <vector>
#include <functional>

namespace engine {

/// Represents a loaded audio clip in memory.
struct AudioClip {
    std::string name;
    std::vector<float> samples;
    int sampleRate = 44100;
    int channels = 2;

    /// Returns the duration in seconds.
    float duration() const;
};

/// The audio playback and mixing engine.
/// Uses foundation::Logger for diagnostic output.
class AudioEngine {
public:
    AudioEngine();
    ~AudioEngine();

    /// Initializes the audio device with the given sample rate and buffer size.
    bool initialize(int sampleRate = 44100, int bufferSize = 512);

    /// Shuts down the audio device and releases resources.
    void shutdown();

    /// Loads an audio clip from a file path.
    AudioClip* loadClip(const std::string& path);

    /// Plays a loaded clip, returning a channel ID.
    int play(const AudioClip* clip, float volume = 1.0f);

    /// Stops playback on a specific channel.
    void stop(int channelId);

    /// Sets the master volume (0.0 to 1.0).
    void setMasterVolume(float volume);

    /// Returns the current master volume.
    float masterVolume() const;

    /// Returns the number of active playback channels.
    int activeChannels() const;

    /// Registers a callback invoked when a clip finishes playing.
    using FinishCallback = std::function<void(int channelId)>;
    void onFinish(FinishCallback callback);

    /// Processes the next audio buffer (called by the audio thread).
    void processBuffer(float* output, int frameCount);

private:
    struct Impl;
    Impl* m_impl = nullptr;
    float m_masterVolume = 1.0f;
    bool m_initialized = false;
    foundation::Logger& m_logger;
};

} // namespace engine
