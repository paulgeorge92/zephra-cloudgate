import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { WeatherService } from './weather.service';
import type { DashboardSummary, SystemStats, DashboardWeather, WeatherLocation, RequestResponse, DiskStats } from '../shared/types';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService, private readonly weather: WeatherService) {}

  @Get()
  async getSummary(): Promise<RequestResponse<DashboardSummary>> {
    const result = await this.dashboard.getSummary();
    return { success: true, result: result };
  }

  @Get('system')
  async getSystem(): Promise<RequestResponse<SystemStats>> {
    const result = await this.dashboard.getSystemStats();
    return { success: true, result: result };
  }

  @Get('storage')
  async getStorage(): Promise<RequestResponse<DiskStats[]>> {
    const result = await this.dashboard.getStorageStats();
    return { success: true, result: result };
  }

  @Get('weather')
  async getWeather(): Promise<RequestResponse<DashboardWeather>> {
    return { success: true, result: await this.weather.getWeather() };
  }

  @Get('weather/location')
  async getWeatherLocation(): Promise<RequestResponse<WeatherLocation>> {
    return { success: true, result: await this.weather.getLocation() };
  }

  @Put('weather/location')
  async saveWeatherLocation(@Body('id') id: unknown): Promise<RequestResponse<WeatherLocation>> {
    return { success: true, result: await this.weather.saveLocation(id) };
  }

  @Get('weather/locations')
  async searchWeatherLocations(@Query('q') query: unknown): Promise<RequestResponse<WeatherLocation[]>> {
    return { success: true, result: await this.weather.search(query) };
  }
}
