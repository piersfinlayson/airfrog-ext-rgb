// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The texts the RGB UI displays. Texts the Airfrog UI also displays are the
// client library's, in deps.js.

export const RGB = {
    TITLE: 'RGB',
    LEDS: 'LEDs',
    LEDS_TIP: (max) => `Airfrog's RGB LED plus any additional RGB LEDs connected to it. 1 to ${max}.`,
    CURRENT: 'Current colour',
    BOOT: 'Boot colour',
    BOOT_TIP: 'The colours set each time Airfrog starts.',
    SET: 'Set',
    CURRENT_SET: 'Current colours set.',
    BOOT_SET: 'Boot colours set.',
    INVALID_LEDS: (max) => `Number of LEDs must be 1 to ${max}.`,
    READ_FAILED: 'Colours not read:',
    SET_FAILED: 'Colours not set:',
    /** afx_rgb_set()'s results, after SET_FAILED. */
    STORAGE_FULL: 'Airfrog settings storage full.',
    IN_PROGRESS: 'Airfrog is busy. Try again.',
    NO_MEMORY: 'Not enough memory on Airfrog.',
    /** The warning while the module isn't running, by GET_EXTENSIONS's reason. */
    RESTART: 'RGB extension not running. Restart Airfrog.',
    TIMED_OUT: 'RGB extension timed out. Restart Airfrog.',
    CRASHED: 'RGB extension crashed. Restart Airfrog.',
    NOT_ENOUGH_MEMORY: 'Not enough memory for the RGB extension. Remove an extension, then restart Airfrog.',
    OTHER_WAMR: 'RGB extension built for another Airfrog firmware. Select Reinstall in the Extensions tab.',
    /** OTHER_WAMR for an unsigned RGB extension, installed from its file. The Extensions tab doesn't have Reinstall for it. */
    OTHER_WAMR_UNSIGNED: 'RGB extension built for another Airfrog firmware. Select Install from file in the Extensions tab.',
    INCOMPATIBLE: 'RGB extension not supported by this Airfrog firmware. Update Airfrog firmware.',
    /** A reply too short for the number of LEDs and the result. */
    UNRECOGNISED_REPLY: 'Invalid reply from the RGB extension.',
};
