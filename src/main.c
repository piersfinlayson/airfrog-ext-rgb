/* RGB extension module. Sets Airfrog's RGB LED colours for the RGB UI and
 * saves the number of LEDs the user enters.
 *
 * A command from the RGB UI contains:
 * - nothing, to read the number of LEDs
 * - flags, count and colours in AWP SET_RGB's layout with count at least 1,
 *   to set the colours with afx_rgb_set() and save count as the number of LEDs
 *
 * The reply contains the number of LEDs and the result, as little-endian
 * 32-bit values. The result is 0 for a read, AFX_ERR_OUT_OF_RANGE for a
 * command in neither form, otherwise afx_rgb_set()'s result. When a set started by a command
 * completes, the module notifies the client that sent it with the completion
 * status as a little-endian 32-bit value.
 */
#include <stddef.h>
#include "airfrog_ext.h"

/* Number of LEDs, saved in Airfrog non-volatile storage under the key "leds".
 * At least 1 as the on-board LED is always fitted. */
static uint16_t leds = 1;
/* The number of LEDs saved, 0 if none, and the one being saved, 0 if none. */
static uint16_t saved;
static uint16_t saving;

/* The client whose set is in progress. */
static afx_client_t setter;

static void save_done(void *ctx, afx_err_t status, const uint8_t *data, uint32_t len);

/* Saves the number of LEDs unless it is saved or being saved. A failed save
 * is tried again at the next set. */
static void save(void)
{
    if (leds == saved || saving)
        return;
    saving = leds;
    afx_err_t err = afx_value_save("leds", &saving, sizeof saving, save_done, NULL);
    if (err != AFX_OK) {
        saving = 0;
        afx_logf(AFX_LOG_ERROR, "saving the number of LEDs: %s", afx_err_name(err));
    }
}

/* Settings save completion callback. */
static void save_done(void *ctx, afx_err_t status, const uint8_t *data, uint32_t len)
{
    (void)ctx;
    (void)data;
    (void)len;
    if (status == AFX_OK)
        saved = saving;
    else
        afx_logf(AFX_LOG_ERROR, "saving the number of LEDs: %s", afx_err_name(status));
    saving = 0;
    save();
}

/* Set completion callback. */
static void set_done(void *ctx, afx_err_t status, const uint8_t *data, uint32_t len)
{
    (void)ctx;
    (void)data;
    (void)len;
    if (status != AFX_OK)
        afx_logf(AFX_LOG_ERROR, "setting the colours: %s", afx_err_name(status));
    afx_err_t err = afx_notify(setter, &status, sizeof status);
    if (err != AFX_OK && err != AFX_ERR_CLOSED)
        afx_logf(AFX_LOG_ERROR, "notify: %s", afx_err_name(err));
}

/* Starts a set from a command in SET_RGB's layout and saves count as the
 * number of LEDs. */
static afx_err_t set(afx_client_t client, const uint8_t *data, uint32_t len)
{
    if (len < AF_SET_RGB_HEAD)
        return AFX_ERR_OUT_OF_RANGE;
    uint16_t flags = afx_u16(data + AF_SET_RGB_FLAGS_OFFSET);
    uint16_t count = afx_u16(data + AF_SET_RGB_COUNT_OFFSET);
    if (count == 0 || len != AF_SET_RGB_HEAD + count * AF_RGB_COLOUR_LEN)
        return AFX_ERR_OUT_OF_RANGE;

    afx_err_t err = afx_rgb_set(flags, data + AF_SET_RGB_HEAD, count, set_done, NULL);
    if (err != AFX_OK)
        return err;
    setter = client;
    leds = count;
    save();
    return AFX_OK;
}

/* Command handler. */
static void command(void *ctx, afx_client_t client, const uint8_t *data, uint32_t len)
{
    (void)ctx;
    int32_t result = len ? set(client, data, len) : AFX_OK;
    uint32_t reply[2] = { leds, (uint32_t)result };
    afx_reply(reply, sizeof reply);
}

/* Module entry point. */
void afx_start(void)
{
    uint16_t value;
    uint32_t len;

    if (afx_value_load("leds", &value, sizeof value, &len) == AFX_OK && len == sizeof value && value > 0)
        leds = saved = value;
    afx_on_command(command, NULL);
}
