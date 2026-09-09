<?php

// Prefix shown in front of a reconstructed "Created On" date. Set to "" to
// display reconstructed dates without any marker; the tooltip naming the source
// stays either way.
$fixdate_marker = '~';

// Dates earlier than the start of this year are treated as implausible and
// rejected. BitTorrent did not exist before 2001.
$fixdate_floor_year = 2001;

// Set to true to write diagnostics through rtDbg().
$fixdate_debug_enabled = false;
