#import <AVFoundation/AVFoundation.h>
#import <dispatch/dispatch.h>
#import <os/signpost.h>
#include <stdatomic.h>
#include <stdbool.h>

// Called from a Rust blocking worker. NSURLSession owns the temporary file.
// Only the calling worker reports progress, never a URL session delegate.
bool folio_download_voice(const char *source, const char *destination, uint64_t bytes,
                          void *state, void (*progress)(void *, uint64_t)) {
    @autoreleasepool {
        NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:source]];
        if (![url.scheme isEqualToString:@"https"]) return false;
        NSURL *output = [NSURL fileURLWithPath:[NSString stringWithUTF8String:destination]];
        NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        config.timeoutIntervalForRequest = 60;
        config.timeoutIntervalForResource = 900;
        NSURLSession *session = [NSURLSession sessionWithConfiguration:config];
        dispatch_semaphore_t complete = dispatch_semaphore_create(0);
        __block BOOL saved = NO;
        NSURLSessionDownloadTask *task = [session downloadTaskWithURL:url completionHandler:
            ^(NSURL *file, NSURLResponse *response, NSError *error) {
                if (!error && file && [response.URL.scheme isEqualToString:@"https"] &&
                    [(NSHTTPURLResponse *)response statusCode] == 200) {
                    saved = [NSFileManager.defaultManager moveItemAtURL:file toURL:output error:nil];
                }
                dispatch_semaphore_signal(complete);
            }];
        [task resume];
        uint64_t previous = 0;
        while (dispatch_semaphore_wait(complete, dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC))) {
            int64_t received = task.countOfBytesReceived;
            if (received <= 0) continue;
            if ((uint64_t)received > bytes) { [task cancel]; continue; }
            if ((uint64_t)received > previous) {
                progress(state, (uint64_t)received - previous);
                previous = (uint64_t)received;
            }
        }
        [session finishTasksAndInvalidate];
        if (saved && bytes > previous) progress(state, bytes - previous);
        return saved;
    }
}

@interface FolioAudioTimeline : NSObject {
@public
    _Atomic(int64_t) completed;
}
@property(nonatomic) int64_t submitted;
@end

@implementation FolioAudioTimeline
- (instancetype)init {
    self = [super init];
    if (self) {
        atomic_init(&completed, 0);
    }
    return self;
}
@end

@interface FolioAudio : NSObject
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) AVAudioPlayerNode *player;
@property(nonatomic, strong) AVAudioUnitTimePitch *pitch;
@property(nonatomic, strong) AVAudioFormat *format;
@property(nonatomic, strong) FolioAudioTimeline *timeline;
@end

@implementation FolioAudio
@end

static void folioAudioError(NSError *error) {
    NSLog(@"Folio audio: %@", error.localizedDescription);
}

void *folio_ios_audio_new(bool adjustTempo) {
    @autoreleasepool {
        FolioAudio *audio = [[FolioAudio alloc] init];
        audio.engine = [[AVAudioEngine alloc] init];
        audio.player = [[AVAudioPlayerNode alloc] init];
        audio.format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:48000 channels:1];
        audio.timeline = [[FolioAudioTimeline alloc] init];
        if (!audio.engine || !audio.player || !audio.format || !audio.timeline) {
            return NULL;
        }
        [audio.engine attachNode:audio.player];
        // A speed change starts a new session. At 1x no time stretching or
        // extra algorithmic latency is needed on either play or resume.
        if (adjustTempo) {
            audio.pitch = [[AVAudioUnitTimePitch alloc] init];
            if (!audio.pitch) return NULL;
            [audio.engine attachNode:audio.pitch];
            [audio.engine connect:audio.player to:audio.pitch format:audio.format];
            [audio.engine connect:audio.pitch to:audio.engine.mainMixerNode format:audio.format];
        } else {
            [audio.engine connect:audio.player to:audio.engine.mainMixerNode format:audio.format];
        }
        return (__bridge_retained void *)audio;
    }
}

void folio_ios_audio_free(void *handle) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge_transfer FolioAudio *)handle;
        [audio.player stop];
        [audio.engine stop];
        [audio.engine reset];
        [AVAudioSession.sharedInstance setActive:NO
                                   withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
                                         error:NULL];
    }
}

bool folio_ios_audio_push(void *handle, const uint8_t *pcm, uint32_t frames) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge FolioAudio *)handle;
        AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:audio.format
                                                               frameCapacity:frames];
        if (!buffer || !buffer.floatChannelData) {
            return false;
        }
        buffer.frameLength = frames;
        float *channel = buffer.floatChannelData[0];
        for (uint32_t i = 0; i < frames; ++i) {
            uint16_t bits = pcm[2 * i] | ((uint16_t)pcm[2 * i + 1] << 8);
            channel[i] = (float)(int16_t)bits / 32768.0f;
        }
        FolioAudioTimeline *timeline = audio.timeline;
        int64_t end = timeline.submitted + frames;
        timeline.submitted = end;
        [audio.player scheduleBuffer:buffer
                              atTime:nil
                             options:0
              completionCallbackType:AVAudioPlayerNodeCompletionDataPlayedBack
                   completionHandler:^(AVAudioPlayerNodeCompletionCallbackType type) {
            if (type == AVAudioPlayerNodeCompletionDataPlayedBack) {
                int64_t played = atomic_load_explicit(&timeline->completed, memory_order_relaxed);
                while (played < end &&
                       !atomic_compare_exchange_weak_explicit(&timeline->completed, &played, end,
                                                              memory_order_relaxed,
                                                              memory_order_relaxed)) {}
            }
        }];
        return true;
    }
}

bool folio_ios_audio_play(void *handle, double rate) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge FolioAudio *)handle;
        if (!audio.engine.isRunning) {
            AVAudioSession *session = AVAudioSession.sharedInstance;
            NSError *error = nil;
            if (![session setCategory:AVAudioSessionCategoryPlayback
                                mode:AVAudioSessionModeSpokenAudio
                             options:0
                               error:&error] ||
                ![session setActive:YES error:&error] ||
                ![audio.engine startAndReturnError:&error]) {
                folioAudioError(error);
                return false;
            }
        }
        if (audio.pitch && audio.pitch.rate != (float)rate) {
            audio.pitch.rate = (float)rate;
        }
        [audio.player play];
        return true;
    }
}

void folio_ios_audio_pause(void *handle) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge FolioAudio *)handle;
        [audio.player pause];
    }
}

void folio_ios_audio_reset_queue(void *handle) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge FolioAudio *)handle;
        // A stopped buffer can still call its completion block. The block
        // updates its original timeline and cannot advance the next queue.
        audio.timeline = [[FolioAudioTimeline alloc] init];
        [audio.player stop];
    }
}

int64_t folio_ios_audio_position(void *handle) {
    @autoreleasepool {
        FolioAudio *audio = (__bridge FolioAudio *)handle;
        if (!audio.engine.isRunning || !audio.player.isPlaying) {
            return -2;
        }
        FolioAudioTimeline *timeline = audio.timeline;
        int64_t completed = atomic_load_explicit(&timeline->completed, memory_order_relaxed);
        if (completed > 0 && completed >= timeline.submitted) {
            return completed;
        }
        AVAudioTime *last = audio.player.lastRenderTime;
        AVAudioTime *time = last ? [audio.player playerTimeForNodeTime:last] : nil;
        if (!time || !time.isSampleTimeValid) {
            return completed > 0 ? completed : -1;
        }
        double latency = audio.engine.outputNode.presentationLatency;
        double rate = 1.0;
        if (audio.pitch) {
            latency += audio.pitch.latency;
            rate = audio.pitch.rate;
        }
        int64_t estimated = time.sampleTime - (int64_t)(latency * time.sampleRate * rate);
        return MAX(completed > 0 ? completed : -1, MIN(estimated, timeline.submitted - 1));
    }
}

void folio_ios_narration_marker(uint8_t event) {
    static os_log_t log;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        log = os_log_create("io.folio.reader", "Narration");
    });
    switch (event) {
        case 0:
            os_signpost_event_emit(log, OS_SIGNPOST_ID_EXCLUSIVE, "Read request");
            break;
        case 1:
            os_signpost_event_emit(log, OS_SIGNPOST_ID_EXCLUSIVE, "First PCM at output clock");
            break;
        case 2:
            os_signpost_event_emit(log, OS_SIGNPOST_ID_EXCLUSIVE, "Stop");
            break;
        case 3:
            os_signpost_event_emit(log, OS_SIGNPOST_ID_EXCLUSIVE, "Models released");
            break;
    }
}
