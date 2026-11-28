/* Test-only wall clock, shared by Python and the native Anki Rust backend.
 * Monotonic clocks remain real so process timeouts keep working.
 * The timestamp file is written atomically by the test driver.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <sys/time.h>

static time_t test_seconds(time_t fallback) {
    const char *path = getenv("MNEMO_TEST_CLOCK");
    if (!path) return fallback;
    int fd = open(path, O_RDONLY);
    if (fd < 0) return fallback;
    char buffer[32] = {0};
    ssize_t length = read(fd, buffer, sizeof(buffer) - 1);
    close(fd);
    return length > 0 ? (time_t)strtoll(buffer, NULL, 10) : fallback;
}
int clock_gettime(clockid_t id, struct timespec *value) {
    static int (*real_clock)(clockid_t, struct timespec *);
    if (!real_clock) real_clock = dlsym(RTLD_NEXT, "clock_gettime");
    int result = real_clock(id, value);
    if (!result && id == CLOCK_REALTIME) value->tv_sec = test_seconds(value->tv_sec);
    return result;
}
time_t time(time_t *value) {
    struct timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    if (value) *value = now.tv_sec;
    return now.tv_sec;
}
int gettimeofday(struct timeval *value, void *zone) {
    (void)zone;
    struct timespec now;
    int result = clock_gettime(CLOCK_REALTIME, &now);
    value->tv_sec = now.tv_sec;
    value->tv_usec = now.tv_nsec / 1000;
    return result;
}
