/**
 * What a user widget gets from dash: its `widget.js` exports `(api) => definition`.
 * Everything here is dash's own instance, so a user widget shares dash's React and
 * Ink (hooks work) and needs no packages of its own. Keep it small: a change that
 * breaks widgets bumps `api` and dash keeps offering the old version.
 */
import { Box, Text } from 'ink';
import { createElement, Fragment, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useTheme } from '../theme/context.js';
import { defineWidget } from '../widgets/types.js';
import { ResourceView } from '../widgets/use-resource.js';

/** The API versions this dash offers. A widget's `api` must be one of them. */
export const USER_WIDGET_APIS = [1] as const;
export const USER_WIDGET_API = 1;

export const userWidgetApi = {
  api: USER_WIDGET_API,
  h: createElement,
  Fragment,
  Box,
  Text,
  z,
  useTheme,
  ResourceView,
  useState,
  useEffect,
  useRef,
  defineWidget,
};

export type UserWidgetApi = typeof userWidgetApi;
